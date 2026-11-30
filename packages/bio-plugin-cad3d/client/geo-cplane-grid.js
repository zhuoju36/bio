/**
 * 工作平面网格的**显示偏好**（P271）。
 *
 * 边界：
 *  - 网格只是绘图辅助：关掉它只 `visible=false`，不删网格几何、不影响工作平面
 *    拾取/三点设置、也不影响捕捉（网格捕捉是 `geo-snap.js` 的另一份开关）。
 *  - 偏好是纯客户端的：只写本机 `localStorage`，不写 `/api/geo`、不进文档、不占
 *    undo，刷新后恢复。
 *  - 存储读写对畸形输入/禁用存储**不抛异常**：读坏值/读不到都退回默认开，写失败
 *    返回可读原因；调用方据此决定是否提示，视觉开关本身仍然立即生效。
 *
 * 存储格式（单 key、单字符串，原子一次写）：
 *   key:   `bio.cplane.grid.enabled`
 *   value: `"true"` / `"false"`
 */

import { resolveCPlaneStorage } from './geo-cplane-store.js'

/** 网格显示偏好 key；刻意不带版本后缀（值只有一个布尔，没有结构演进问题）。 */
export const CPLANE_GRID_STORAGE_KEY = 'bio.cplane.grid.enabled'

/** 默认开：工作平面网格是默认可见的绘图辅助。 */
export const CPLANE_GRID_DEFAULT = true

/**
 * 把存储里的原始字符串解析成布尔。
 *
 * 兼容早期/手写的几种写法（true/false、1/0、on/off）；空值与无法识别的坏值
 * 一律按默认开处理——用户没表达过“关”时不应该悄悄把网格藏起来。
 *
 * @param {unknown} raw
 * @returns {boolean}
 */
export function parseCPlaneGridEnabled(raw) {
  if (raw === null || raw === undefined) return CPLANE_GRID_DEFAULT
  const value = String(raw).trim().toLowerCase()
  if (value === 'false' || value === '0' || value === 'off' || value === 'no') return false
  if (value === 'true' || value === '1' || value === 'on' || value === 'yes') return true
  return CPLANE_GRID_DEFAULT
}

/**
 * 读网格显示偏好；storage 不可用/读取抛错时退回默认开。
 *
 * @param {unknown} [storage] 显式注入（单测）；缺省用 `globalThis.localStorage`
 * @returns {boolean}
 */
export function readCPlaneGridEnabled(storage) {
  const resolved = resolveCPlaneStorage(storage)
  if (resolved === null) return CPLANE_GRID_DEFAULT
  try {
    return parseCPlaneGridEnabled(resolved.getItem(CPLANE_GRID_STORAGE_KEY))
  } catch {
    return CPLANE_GRID_DEFAULT
  }
}

/**
 * 写网格显示偏好。
 *
 * @param {unknown} storage 显式注入；缺省用 `globalThis.localStorage`
 * @param {boolean} enabled
 * @returns {{ok:true, enabled:boolean} | {ok:false, message:string, enabled:boolean}}
 */
export function writeCPlaneGridEnabled(storage, enabled) {
  const next = enabled !== false
  const resolved = resolveCPlaneStorage(storage)
  if (resolved === null) {
    return {
      ok: false,
      enabled: next,
      message: '当前环境无法访问浏览器存储（localStorage），网格显示偏好刷新后不会保留。',
    }
  }
  try {
    resolved.setItem(CPLANE_GRID_STORAGE_KEY, next ? 'true' : 'false')
    return { ok: true, enabled: next }
  } catch (error) {
    return {
      ok: false,
      enabled: next,
      message: `写入网格显示偏好失败：${error instanceof Error ? error.message : String(error)}`,
    }
  }
}

/**
 * 状态栏/命令回执的统一文案（与「捕捉：开」同一口径）。
 *
 * @param {boolean} enabled
 * @returns {string}
 */
export function cplaneGridStatusText(enabled) {
  return enabled === false ? '网格：关' : '网格：开'
}
