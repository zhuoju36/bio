/**
 * Gumball 开关的本机偏好（P270）。
 *
 * 定位：
 *  - 纯客户端显示/交互偏好：不进几何文档、不进 undo，也不跟文档 Guid 绑定；
 *  - 只决定“选中对象时是否画三轴手柄”，**不**改变选择高亮，也**不**影响
 *    移动/旋转/缩放命令、脚本或 AI 的变换能力（那些走 `geo-transform`）；
 *  - storage 由调用方注入（浏览器是 `localStorage`，单测是内存 Map），
 *    所有函数对畸形输入 / 被禁用的存储都不抛异常。
 *
 * 存储格式（单 key，简单字符串）：
 *   key: `bio.gumball.enabled`
 *   value: `"true"` | `"false"`
 *
 * 读不到 / 空字符串 / 未知值一律按**默认开**：这是显示偏好，坏数据不能把
 * 用户的手柄默默藏掉；真正关闭必须写成明确的 `"false"`。
 */

/** 存储 key；只有开关一个布尔值，不需要版本号。 */
export const GUMBALL_ENABLED_STORAGE_KEY = 'bio.gumball.enabled'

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
 * 浏览器隐私模式 / 被策略禁用时访问 `localStorage` 本身就会抛 SecurityError，
 * 所以这里必须 try/catch，不能假设它一定存在。
 *
 * @param {unknown} [candidate]
 * @returns {Storage | null}
 */
export function resolveGumballStorage(candidate) {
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

/**
 * 读 Gumball 开关；缺省 / 存储不可用 / 坏值都返回默认开。
 *
 * @param {unknown} storage
 * @returns {boolean}
 */
export function readGumballEnabled(storage) {
  if (!isStorageLike(storage)) return true
  let raw
  try {
    raw = storage.getItem(GUMBALL_ENABLED_STORAGE_KEY)
  } catch {
    return true
  }
  if (typeof raw !== 'string') return true
  const value = raw.trim().toLowerCase()
  // 只把明确写下的关闭值当成关闭；`"true"`/`"1"`/未知值都回到默认开。
  return !(value === 'false' || value === '0' || value === 'off')
}

/**
 * 写 Gumball 开关；返回可展示的失败原因（写入配额 / 隐私模式）。
 *
 * 不抛异常：开关本身仍然生效，只是刷新后回到上次成功持久化的值。
 *
 * @param {unknown} storage
 * @param {boolean} enabled
 * @returns {{ok:true, enabled:boolean} | {ok:false, enabled:boolean, message:string}}
 */
export function writeGumballEnabled(storage, enabled) {
  const value = enabled === true
  if (!isStorageLike(storage)) {
    return {
      ok: false,
      enabled: value,
      message: '当前环境无法访问浏览器存储（localStorage），Gumball 开关不会被记住。',
    }
  }
  try {
    storage.setItem(GUMBALL_ENABLED_STORAGE_KEY, value ? 'true' : 'false')
    return { ok: true, enabled: value }
  } catch (error) {
    return {
      ok: false,
      enabled: value,
      message: `保存 Gumball 开关失败：${errorText(error)}`,
    }
  }
}

/**
 * 开关状态机（与 `createControlPointState` 同形）：视图/命令/状态栏共用一份。
 *
 * 订阅者异常不会打断其它订阅者，也不会让开关写失败。
 *
 * @param {boolean} [initial]
 */
export function createGumballState(initial = true) {
  let enabled = initial === true
  const listeners = new Set()
  const get = () => ({ enabled })
  const emit = () => {
    const value = get()
    for (const listener of [...listeners]) {
      try {
        listener(value)
      } catch {
        // 订阅者异常不能打断其它订阅者 / 命令流程。
      }
    }
  }
  const setEnabled = (next) => {
    const value = next === true
    if (value === enabled) return get()
    enabled = value
    emit()
    return get()
  }
  const toggle = () => setEnabled(!enabled)
  const subscribe = (listener) => {
    if (typeof listener !== 'function') return () => {}
    listeners.add(listener)
    return () => listeners.delete(listener)
  }
  return { get, setEnabled, toggle, subscribe }
}

/** 状态栏文案：只显示开关本身，详细说明放 title。 */
export function formatGumballState(enabled) {
  return enabled === true ? 'Gumball：开' : 'Gumball：关'
}
