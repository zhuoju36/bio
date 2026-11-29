/**
 * 命名视图（View）的**本机存储层**（P212）。
 *
 * 定位与边界：
 *  - 命名视图是纯客户端的“相机状态 + 可选显示模式”快照：不写 `/api/geo`、
 *    不进 undo、不跟文档 Guid 绑定。切换文档后仍可加载（相机与文档无关）。
 *  - 这层只做“名称/相机校验 + JSON 读写 + 列表 CRUD”，不 import DOM；storage
 *    由调用方注入（浏览器里是 `localStorage`，单测里是内存 Map）。
 *  - 所有函数对畸形输入**不抛异常**：损坏 JSON、非数组结构、缺字段、写入配额
 *    不足都翻译成 `{ok:false, message}` 或跳过坏条目。
 *
 * 存储格式（单 key，读写是原子的一次 JSON）：
 *   key: `bio.cad3d.views.v1`
 *   value: `{"version":1,"views":[{"name":"视角1","camera":{...},
 *            "displayMode":"shaded","createdAt":173...}]}`
 *
 * 相机字段：`position` / `target` / `up`（各 3 个有限数）、`fov`、可选 `zoom`、
 * `projection`（`perspective` | `orthographic`）。目前平台只有透视相机，但格式
 * 预留 projection 以便将来切正交时不用换 key。
 *
 * 名称唯一性按**不区分大小写**比较（与图层名/工作平面同一口径）。覆盖同名由
 * UI 先确认，这里只负责真正写下去并回报 `overwritten`。
 */

import { isDisplayMode } from './geo-display.js'

/** 存储 key；版本号进 key，未来结构不兼容时直接换前缀，不和旧数据混读。 */
export const VIEW_STORAGE_KEY = 'bio.cad3d.views.v1'

/** 名称长度上限（与图层名一致）。 */
export const VIEW_NAME_MAX_LENGTH = 64

/** 命名视图条数上限：底栏/管理对话框是给人看的，不是数据库。 */
export const VIEW_MAX_COUNT = 50

const NAME_CONTROL_PATTERN = /[\u0000-\u001f\u007f]/

function isRecord(value) {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
}

/** 名称是否合法：字符串、去首尾空白后 1–64 字符、不含控制字符。 */
export function isValidViewName(name) {
  if (typeof name !== 'string') return false
  const trimmed = name.trim()
  if (trimmed === '' || trimmed.length > VIEW_NAME_MAX_LENGTH) return false
  return !NAME_CONTROL_PATTERN.test(trimmed)
}

/** 合法名称的规范化（trim）；非法返回 null。 */
export function normalizeViewName(name) {
  return isValidViewName(name) ? name.trim() : null
}

function vec3Of(value) {
  if (!Array.isArray(value) || value.length !== 3) return null
  const [x, y, z] = value
  if (![x, y, z].every((entry) => Number.isFinite(entry))) return null
  return [x, y, z]
}

/** up 是方向向量：全零会让 lookAt 退化，按非法处理。 */
function isUsableUp(up) {
  return Math.hypot(up[0], up[1], up[2]) > 1e-9
}

/**
 * 归一化一份相机状态；缺字段/非数字/坏 up 返回 null（调用方据此报可操作错误）。
 *
 * 容差口径与验收一致：位置/目标/up 原样保存（不做四舍五入），加载后误差只来自
 * 浮点序列化本身（JSON 数字往返是精确的，实测 0）。
 *
 * @param {unknown} value
 * @returns {{position:number[], target:number[], up:number[], fov:number,
 *   zoom?:number, projection:'perspective'|'orthographic'}|null}
 */
export function normalizeCameraState(value) {
  if (!isRecord(value)) return null
  const position = vec3Of(value.position)
  const target = vec3Of(value.target)
  const up = vec3Of(value.up)
  if (position === null || target === null || up === null) return null
  if (!isUsableUp(up)) return null
  const fov = Number.isFinite(value.fov) && value.fov > 1 && value.fov < 179 ? value.fov : 45
  if (
    value.projection !== undefined &&
    value.projection !== 'perspective' &&
    value.projection !== 'orthographic'
  ) {
    return null
  }
  const camera = {
    position: [...position],
    target: [...target],
    up: [...up],
    fov,
    projection: value.projection === 'orthographic' ? 'orthographic' : 'perspective',
  }
  if (Number.isFinite(value.zoom) && value.zoom > 0) camera.zoom = value.zoom
  return camera
}

function cloneCamera(camera) {
  const cloned = {
    position: [...camera.position],
    target: [...camera.target],
    up: [...camera.up],
    fov: camera.fov,
    projection: camera.projection,
  }
  if (camera.zoom !== undefined) cloned.zoom = camera.zoom
  return cloned
}

function sameVec(left, right, tolerance) {
  return (
    Math.abs(left[0] - right[0]) <= tolerance &&
    Math.abs(left[1] - right[1]) <= tolerance &&
    Math.abs(left[2] - right[2]) <= tolerance
  )
}

/**
 * 两份相机状态在容差内是否一致（状态栏判断“当前视图是否仍是最新加载的命名
 * 视图”；手动旋转/缩放出漂移后清除徽标）。
 */
export function camerasMatch(left, right, tolerance = 1e-6) {
  const a = normalizeCameraState(left)
  const b = normalizeCameraState(right)
  if (a === null || b === null) return false
  if (!sameVec(a.position, b.position, tolerance)) return false
  if (!sameVec(a.target, b.target, tolerance)) return false
  if (!sameVec(a.up, b.up, tolerance)) return false
  if (Math.abs(a.fov - b.fov) > tolerance) return false
  const zoomA = a.zoom ?? 1
  const zoomB = b.zoom ?? 1
  if (Math.abs(zoomA - zoomB) > tolerance) return false
  return a.projection === b.projection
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
export function resolveViewStorage(candidate) {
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
  '当前环境无法访问浏览器存储（localStorage），命名视图不可用。'

function corruptMessage(reason) {
  return `已保存的命名视图数据已损坏（${reason}），无法读取；重新保存一个视图会重建列表。`
}

/**
 * 读整份存储。
 *
 * @returns {{ok:true, entries:object[], skipped:number} |
 *   {ok:false, entries:object[], message:string}}
 */
function readState(storage) {
  if (!isStorageLike(storage)) {
    return { ok: false, entries: [], message: NO_STORAGE_MESSAGE }
  }
  let raw
  try {
    raw = storage.getItem(VIEW_STORAGE_KEY)
  } catch (error) {
    return {
      ok: false,
      entries: [],
      message: `读取本地命名视图失败：${errorText(error)}`,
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
  // 兼容早期“直接存数组”的写法；当前写入的是 {version, views}。
  const list = Array.isArray(parsed)
    ? parsed
    : isRecord(parsed) && Array.isArray(parsed.views)
      ? parsed.views
      : null
  if (list === null) {
    return { ok: false, entries: [], message: corruptMessage('缺少 views 数组') }
  }
  const entries = []
  const seen = new Set()
  let skipped = 0
  for (const item of list) {
    const name = normalizeViewName(item?.name)
    const camera = normalizeCameraState(item?.camera)
    if (name === null || camera === null) {
      skipped += 1
      continue
    }
    // 手改数据可能出现同名条目：保留第一条，其余跳过（列表不允许重复名）。
    if (seen.has(name.toLowerCase())) {
      skipped += 1
      continue
    }
    seen.add(name.toLowerCase())
    const entry = {
      name,
      camera,
      createdAt: Number.isFinite(item.createdAt) ? item.createdAt : 0,
    }
    if (typeof item.displayMode === 'string' && isDisplayMode(item.displayMode)) {
      entry.displayMode = item.displayMode
    }
    entries.push(entry)
  }
  // 条数上限也在读取侧兜底：旧数据/手改数据超限时只取前 50 条。
  if (entries.length > VIEW_MAX_COUNT) {
    skipped += entries.length - VIEW_MAX_COUNT
    entries.length = VIEW_MAX_COUNT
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
      VIEW_STORAGE_KEY,
      JSON.stringify({ version: 1, views: entries }),
    )
  } catch (error) {
    return {
      ok: false,
      message: `写入本地命名视图失败：${errorText(error)}`,
    }
  }
  return { ok: true }
}

function sameName(left, right) {
  return left.toLowerCase() === right.toLowerCase()
}

/**
 * 列出本机保存的命名视图（按写入顺序，先保存的在前）。
 *
 * 损坏 JSON 返回 `{ok:false, views:[], message}`——空列表 + 可读原因；
 * 单个坏条目只跳过（`skipped` 计数），不影响其它好条目。
 *
 * @param {unknown} storage
 * @returns {{ok:boolean, views:Array, message?:string, skipped?:number}}
 */
export function listViews(storage) {
  const state = readState(storage)
  if (!state.ok) return { ok: false, views: [], message: state.message }
  return {
    ok: true,
    views: state.entries.map((entry) => ({
      ...entry,
      camera: cloneCamera(entry.camera),
    })),
    skipped: state.skipped,
  }
}

/**
 * 按名称查找（不区分大小写）。
 *
 * @returns {{ok:false, message:string} | {ok:true, found:false} |
 *   {ok:true, found:true, entry:object}}
 */
export function findView(storage, name) {
  const wanted = normalizeViewName(name)
  if (wanted === null) {
    return { ok: false, message: '视图名称必须是 1–64 字符、非空且不含控制字符。' }
  }
  const state = readState(storage)
  if (!state.ok) return { ok: false, message: state.message }
  const entry = state.entries.find((item) => sameName(item.name, wanted))
  if (entry === undefined) return { ok: true, found: false }
  return {
    ok: true,
    found: true,
    entry: { ...entry, camera: cloneCamera(entry.camera) },
  }
}

/**
 * 保存（新增或覆盖同名）。
 *
 * 名称非法 / 相机字段不全 / storage 不可用都**不写**并返回 `{ok:false, message}`。
 * 存储损坏时允许借助这次保存重建列表（`recovered:true`）。
 * 条数上限只拦“新增”：覆盖已有条目在满 50 条时仍然允许。
 *
 * @param {unknown} storage
 * @param {unknown} name
 * @param {unknown} camera
 * @param {unknown} [displayMode]
 * @returns {{ok:true, entry:object, overwritten:boolean, recovered:boolean}
 *   | {ok:false, message:string}}
 */
export function saveView(storage, name, camera, displayMode) {
  const normalizedName = normalizeViewName(name)
  if (normalizedName === null) {
    return { ok: false, message: '视图名称必须是 1–64 字符、非空且不含控制字符。' }
  }
  const normalizedCamera = normalizeCameraState(camera)
  if (normalizedCamera === null) {
    return {
      ok: false,
      message: '相机状态不完整（需要 position / target / up 各 3 个有限数）。',
    }
  }
  if (!isStorageLike(storage)) return { ok: false, message: NO_STORAGE_MESSAGE }
  const state = readState(storage)
  // 损坏的旧数据按空列表处理：这次保存就是重建动作，条目不会丢第二次。
  const entries = state.ok ? state.entries : []
  const index = entries.findIndex((item) => sameName(item.name, normalizedName))
  if (index < 0 && entries.length >= VIEW_MAX_COUNT) {
    return {
      ok: false,
      message: `最多保存 ${VIEW_MAX_COUNT} 个命名视图；请先在「管理视图…」里删除不用的视图。`,
    }
  }
  const previous = index >= 0 ? entries[index] : undefined
  const entry = {
    name: normalizedName,
    camera: cloneCamera(normalizedCamera),
    // 覆盖同名视为“更新这个视图”：保留首次保存时间，方便列表稳定排序。
    createdAt: previous === undefined ? Date.now() : previous.createdAt,
  }
  if (typeof displayMode === 'string' && isDisplayMode(displayMode)) {
    entry.displayMode = displayMode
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
    entry: { ...entry, camera: cloneCamera(entry.camera) },
    overwritten,
    recovered: !state.ok,
  }
}

/**
 * 按名称加载。
 *
 * @returns {{ok:true, name:string, camera:object, displayMode?:string,
 *   createdAt:number} | {ok:false, message:string}}
 */
export function loadView(storage, name) {
  const found = findView(storage, name)
  if (!found.ok) return found
  if (!found.found) {
    const wanted = typeof name === 'string' ? name.trim() : String(name)
    return {
      ok: false,
      message: `没有名为「${wanted}」的命名视图。用「管理视图…」查看已保存的视图。`,
    }
  }
  const result = {
    ok: true,
    name: found.entry.name,
    camera: found.entry.camera,
    createdAt: found.entry.createdAt,
  }
  if (found.entry.displayMode !== undefined) result.displayMode = found.entry.displayMode
  return result
}

/**
 * 删除一个命名视图；名称按不区分大小写匹配，返回实际删除的存储名。
 *
 * @returns {{ok:true, removed:boolean, name:string} | {ok:false, message:string}}
 */
export function deleteView(storage, name) {
  const wanted = normalizeViewName(name)
  if (wanted === null) {
    return { ok: false, message: '视图名称必须是 1–64 字符、非空且不含控制字符。' }
  }
  const state = readState(storage)
  if (!state.ok) return { ok: false, message: state.message }
  const index = state.entries.findIndex((item) => sameName(item.name, wanted))
  if (index < 0) {
    return {
      ok: false,
      message: `没有名为「${wanted}」的命名视图。用「管理视图…」查看已保存的视图。`,
    }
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
export function renameView(storage, oldName, newName) {
  const from = normalizeViewName(oldName)
  if (from === null) {
    return { ok: false, message: '原视图名称必须是 1–64 字符、非空且不含控制字符。' }
  }
  const to = normalizeViewName(newName)
  if (to === null) {
    return { ok: false, message: '新视图名称必须是 1–64 字符、非空且不含控制字符。' }
  }
  const state = readState(storage)
  if (!state.ok) return { ok: false, message: state.message }
  const index = state.entries.findIndex((item) => sameName(item.name, from))
  if (index < 0) {
    return {
      ok: false,
      message: `没有名为「${from}」的命名视图。用「管理视图…」查看已保存的视图。`,
    }
  }
  const conflict = state.entries.findIndex(
    (item, entryIndex) => entryIndex !== index && sameName(item.name, to),
  )
  if (conflict >= 0) {
    return { ok: false, message: `已存在名为「${to}」的命名视图，重命名会冲突。` }
  }
  const current = state.entries[index]
  const next = { ...current, name: to }
  state.entries[index] = next
  const written = writeState(storage, state.entries)
  if (!written.ok) return written
  return {
    ok: true,
    from: current.name,
    entry: { ...next, camera: cloneCamera(next.camera) },
  }
}
