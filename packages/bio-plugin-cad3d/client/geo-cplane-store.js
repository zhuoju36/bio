/**
 * 命名工作平面（CPlane）的**本机存储层**（M7/P198）。
 *
 * 定位与边界：
 *  - 工作平面是纯客户端的“绘图辅助”状态，不属于模型文档：不写 `/api/geo`、
 *    不进 undo、不跟文档 Guid 绑定。命名保存只是让用户下次快速取回同一朝向。
 *  - 这层只做“名称校验 + JSON 读写 + 列表 CRUD”，不 import DOM，storage 由调用方
 *    注入（浏览器里是 `localStorage`，单测里是内存 Map）；同一套纯函数两边都跑。
 *  - 所有函数对畸形输入**不抛异常**：损坏 JSON、非数组结构、缺字段、写入配额不足
 *    都翻译成 `{ok:false, message}` 或跳过坏条目。只读打开一个坏存储时的体验是
 *    “看到哪里坏了”，不是整页崩掉。
 *
 * 存储格式（单 key，读写是原子的一次 JSON）：
 *   key: `bio.cad3d.cplanes.v1`
 *   value: `{"version":1,"planes":[{"name":"斜屋面","plane":{...},"createdAt":173...}]}`
 *
 * 名称唯一性按**不区分大小写**比较（与图层名同一口径，避免 "Roof"/"roof"
 * 在列表里看起来是两条一模一样的记录）。覆盖同名由 UI 先确认，这里只负责
 * 真正写下去并回报 `overwritten`。
 */

import { isCPlaneLike, normalizeCPlane } from './geo-cplane.js'

/** 存储 key；版本号进 key，未来结构不兼容时直接换前缀，不和旧数据混读。 */
export const CPLANE_STORAGE_KEY = 'bio.cad3d.cplanes.v1'

/** 名称长度上限（与图层名一致）。 */
export const CPLANE_NAME_MAX_LENGTH = 64

const NAME_CONTROL_PATTERN = /[\u0000-\u001f\u007f]/

/** 名称是否合法：字符串、去首尾空白后 1–64 字符、不含控制字符。 */
export function isValidCPlaneName(name) {
  if (typeof name !== 'string') return false
  const trimmed = name.trim()
  if (trimmed === '' || trimmed.length > CPLANE_NAME_MAX_LENGTH) return false
  return !NAME_CONTROL_PATTERN.test(trimmed)
}

/** 合法名称的规范化（trim）；非法返回 null，调用方据此报可操作错误。 */
export function normalizeCPlaneName(name) {
  return isValidCPlaneName(name) ? name.trim() : null
}

/** 读一个 storage 形状的对象；缺失 / 被禁用的 localStorage 都返回 null。 */
function isStorageLike(storage) {
  return (
    storage !== null &&
    typeof storage === 'object' &&
    typeof storage.getItem === 'function' &&
    typeof storage.setItem === 'function'
  )
}

/**
 * 解析可用的 storage：显式注入优先，否则退回 `globalThis.localStorage`。
 *
 * 浏览器隐私模式/被策略禁用时访问 `localStorage` 本身就会抛 SecurityError，
 * 所以这里必须 try/catch，不能假设它一定存在。
 *
 * @param {unknown} [candidate]
 * @returns {Storage | null}
 */
export function resolveCPlaneStorage(candidate) {
  if (isStorageLike(candidate)) return candidate
  try {
    const fallback = globalThis.localStorage
    return isStorageLike(fallback) ? fallback : null
  } catch {
    return null
  }
}

function errorText(error) {
  return error instanceof Error ? error.message : String(error)
}

const NO_STORAGE_MESSAGE =
  '当前环境无法访问浏览器存储（localStorage），已保存的工作平面不可用。'

function corruptMessage(reason) {
  return `已保存的工作平面数据已损坏（${reason}），无法读取；保存新平面会重建列表。`
}

/**
 * 读整份存储。
 *
 * @returns {{ok:true, entries:Array<{name:string, plane:object, createdAt:number}>, skipped:number} |
 *   {ok:false, entries:Array, message:string}}
 */
function readState(storage) {
  if (!isStorageLike(storage)) {
    return { ok: false, entries: [], message: NO_STORAGE_MESSAGE }
  }
  let raw
  try {
    raw = storage.getItem(CPLANE_STORAGE_KEY)
  } catch (error) {
    return {
      ok: false,
      entries: [],
      message: `读取本地工作平面失败：${errorText(error)}`,
    }
  }
  if (raw === null || raw === undefined || raw === '') {
    return { ok: true, entries: [], skipped: 0 }
  }
  let parsed
  try {
    parsed = JSON.parse(raw)
  } catch {
    return { ok: false, entries: [], message: corruptMessage('不是合法 JSON') }
  }
  // 兼容早期“直接存数组”的写法；当前写入的是 {version, planes}。
  const list = Array.isArray(parsed)
    ? parsed
    : parsed !== null && typeof parsed === 'object' && Array.isArray(parsed.planes)
      ? parsed.planes
      : null
  if (list === null) {
    return { ok: false, entries: [], message: corruptMessage('缺少 planes 数组') }
  }
  const entries = []
  let skipped = 0
  for (const item of list) {
    const name = normalizeCPlaneName(item?.name)
    if (name === null || !isCPlaneLike(item?.plane)) {
      skipped += 1
      continue
    }
    entries.push({
      name,
      plane: normalizeCPlane(item.plane),
      createdAt: Number.isFinite(item.createdAt) ? item.createdAt : 0,
    })
  }
  return { ok: true, entries, skipped }
}

/** 写整份存储；配额不足/被拒也返回可读错误，不抛。 */
function writeState(storage, entries) {
  if (!isStorageLike(storage)) {
    return { ok: false, message: NO_STORAGE_MESSAGE }
  }
  try {
    storage.setItem(
      CPLANE_STORAGE_KEY,
      JSON.stringify({ version: 1, planes: entries }),
    )
  } catch (error) {
    return {
      ok: false,
      message: `写入本地工作平面失败：${errorText(error)}`,
    }
  }
  return { ok: true }
}

function sameName(left, right) {
  return left.toLowerCase() === right.toLowerCase()
}

/**
 * 列出本机保存的工作平面（按写入顺序，先保存的在前）。
 *
 * 损坏 JSON 返回 `{ok:false, planes:[], message}`——空列表 + 可读原因；
 * 单个坏条目只跳过（`skipped` 计数），不影响其它好条目。
 *
 * @param {unknown} storage
 * @returns {{ok:boolean, planes:Array, message?:string, skipped?:number}}
 */
export function listCPlanes(storage) {
  const state = readState(storage)
  if (!state.ok) return { ok: false, planes: [], message: state.message }
  return { ok: true, planes: state.entries, skipped: state.skipped }
}

/**
 * 按名称查找（不区分大小写）。
 *
 * @returns {{ok:false, message:string} | {ok:true, found:false} | {ok:true, found:true, entry:object}}
 */
export function findCPlane(storage, name) {
  const wanted = normalizeCPlaneName(name)
  if (wanted === null) {
    return { ok: false, message: '工作平面名称必须是 1–64 字符、非空且不含控制字符。' }
  }
  const state = readState(storage)
  if (!state.ok) return { ok: false, message: state.message }
  const entry = state.entries.find((item) => sameName(item.name, wanted))
  return entry === undefined
    ? { ok: true, found: false }
    : { ok: true, found: true, entry: { ...entry, plane: clonePlane(entry.plane) } }
}

function clonePlane(plane) {
  return {
    name: plane.name,
    origin: [...plane.origin],
    xAxis: [...plane.xAxis],
    yAxis: [...plane.yAxis],
    normal: [...plane.normal],
  }
}

/**
 * 保存（新增或覆盖同名）。
 *
 * 名称非法 / 平面字段不全 / storage 不可用都**不写**并返回 `{ok:false, message}`。
 * 存储损坏时允许借助这次保存重建列表（`recovered:true`），不让用户卡在坏数据上。
 *
 * @param {unknown} storage
 * @param {unknown} name
 * @param {unknown} plane
 * @returns {{ok:true, entry:object, overwritten:boolean, recovered:boolean} | {ok:false, message:string}}
 */
export function saveCPlane(storage, name, plane) {
  const normalizedName = normalizeCPlaneName(name)
  if (normalizedName === null) {
    return { ok: false, message: '工作平面名称必须是 1–64 字符、非空且不含控制字符。' }
  }
  if (!isCPlaneLike(plane)) {
    return { ok: false, message: '工作平面数据不完整（需要 origin / xAxis / yAxis）。' }
  }
  if (!isStorageLike(storage)) return { ok: false, message: NO_STORAGE_MESSAGE }
  const state = readState(storage)
  // 损坏的旧数据按空列表处理：这次保存就是重建动作，条目不会丢第二次。
  const entries = state.ok ? state.entries : []
  const index = entries.findIndex((item) => sameName(item.name, normalizedName))
  const entry = {
    name: normalizedName,
    plane: normalizeCPlane(plane),
    createdAt: Date.now(),
  }
  let overwritten = false
  if (index >= 0) {
    overwritten = true
    entries[index] = entry
  } else {
    entries.push(entry)
  }
  const written = writeState(storage, entries)
  if (!written.ok) return written
  return {
    ok: true,
    entry: { ...entry, plane: clonePlane(entry.plane) },
    overwritten,
    recovered: !state.ok,
  }
}

/**
 * 按名称加载。
 *
 * @returns {{ok:true, name:string, plane:object, createdAt:number} | {ok:false, message:string}}
 */
export function loadCPlane(storage, name) {
  const found = findCPlane(storage, name)
  if (!found.ok) return found
  if (!found.found) {
    return { ok: false, message: `没有名为「${String(name).trim()}」的工作平面。` }
  }
  return {
    ok: true,
    name: found.entry.name,
    plane: found.entry.plane,
    createdAt: found.entry.createdAt,
  }
}

/**
 * 删除一个命名平面；名称按不区分大小写匹配，返回实际删除的存储名。
 *
 * @returns {{ok:true, removed:boolean, name:string} | {ok:false, message:string}}
 */
export function deleteCPlane(storage, name) {
  const wanted = normalizeCPlaneName(name)
  if (wanted === null) {
    return { ok: false, message: '工作平面名称必须是 1–64 字符、非空且不含控制字符。' }
  }
  const state = readState(storage)
  if (!state.ok) return { ok: false, message: state.message }
  const index = state.entries.findIndex((item) => sameName(item.name, wanted))
  if (index < 0) {
    return { ok: false, message: `没有名为「${wanted}」的工作平面。` }
  }
  const [removed] = state.entries.splice(index, 1)
  const written = writeState(storage, state.entries)
  if (!written.ok) return written
  return { ok: true, removed: true, name: removed.name }
}

/**
 * 重命名；新名不能与其它条目（不区分大小写）重名。`createdAt` 保持不变。
 *
 * @returns {{ok:true, entry:object, from:string} | {ok:false, message:string}}
 */
export function renameCPlane(storage, oldName, newName) {
  const from = normalizeCPlaneName(oldName)
  if (from === null) {
    return { ok: false, message: '原工作平面名称必须是 1–64 字符、非空且不含控制字符。' }
  }
  const to = normalizeCPlaneName(newName)
  if (to === null) {
    return { ok: false, message: '新工作平面名称必须是 1–64 字符、非空且不含控制字符。' }
  }
  const state = readState(storage)
  if (!state.ok) return { ok: false, message: state.message }
  const index = state.entries.findIndex((item) => sameName(item.name, from))
  if (index < 0) {
    return { ok: false, message: `没有名为「${from}」的工作平面。` }
  }
  const conflict = state.entries.findIndex(
    (item, entryIndex) => entryIndex !== index && sameName(item.name, to),
  )
  if (conflict >= 0) {
    return { ok: false, message: `已存在名为「${to}」的工作平面，重命名会冲突。` }
  }
  const current = state.entries[index]
  const next = { ...current, name: to }
  state.entries[index] = next
  const written = writeState(storage, state.entries)
  if (!written.ok) return written
  return {
    ok: true,
    from: current.name,
    entry: { ...next, plane: clonePlane(next.plane) },
  }
}
