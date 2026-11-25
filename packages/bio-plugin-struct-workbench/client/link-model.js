/**
 * 连接（Link）在**模型树 / 属性面板**里的纯函数与跨包请求。
 *
 * ## 派生 warning 只读服务端
 *
 * `link-dangling-endpoint` 是**派生期** warning：唯一权威是
 * `bio-struct-model/src/derive.ts`。这里曾经按同一规则重算过一遍（端点只被
 * 该 Link 引用 + 无构件 + 无支座），两份实现已经出现边界差异（变截面桩号
 * 处的中间结点看不到、端点恰落在桩号上会多报）。
 *
 * 现在只消费服务端 `/api/struct/state` 快照（或编辑响应）里的 `warnings`：
 * {@link linkWarnings} 按 `code` + `linkId` 过滤，**完全不看文档几何**。
 * 快照里没有这个字段时返回空数组，但调用方负责区分"读不到"与"没有 warning"
 * （`view.warnings === undefined` 不展示任何告示，也不自行推断）。
 *
 * ## 树/属性面板怎么改文档
 *
 * 不直接 POST：连接的写入口与刚度对话框都在 `bio-plugin-struct`（视口插件），
 * 这里只派发窗口事件 `bio:struct-link-edit` / `bio:struct-link-delete`。
 * `detail.handled` 由接住的一方置 true；没有视口时如实提示"当前没有连接编辑器"，
 * 而不是点一下什么都不发生。
 */

import { t } from './i18n.js'
import { blockedNotice, canEditModel } from './model-lock.js'

/** 工作台 → 视口：请求打开连接刚度对话框。`detail = { link, handled }`。 */
export const LINK_EDIT_EVENT = 'bio:struct-link-edit'

/** 工作台 → 视口：请求删除一条连接。`detail = { id, handled }`。 */
export const LINK_DELETE_EVENT = 'bio:struct-link-delete'

const LINK_AXES = Object.freeze([
  { key: 'k1', axis: 'UX', kind: 'translation', unit: 'N/m' },
  { key: 'k2', axis: 'UY', kind: 'translation', unit: 'N/m' },
  { key: 'k3', axis: 'UZ', kind: 'translation', unit: 'N/m' },
  { key: 'k4', axis: 'RX', kind: 'rotation', unit: 'N·m/rad' },
  { key: 'k5', axis: 'RY', kind: 'rotation', unit: 'N·m/rad' },
  { key: 'k6', axis: 'RZ', kind: 'rotation', unit: 'N·m/rad' },
])

function finiteNumber(value) {
  return typeof value === 'number' && Number.isFinite(value) ? value : undefined
}

function normalizePoint(value) {
  if (
    !Array.isArray(value) ||
    value.length !== 3 ||
    !value.every((component) => typeof component === 'number' && Number.isFinite(component))
  ) {
    return undefined
  }
  return [value[0], value[1], value[2]]
}

/** 坐标三位小数：`(6.000, 0.000, 4.000)`。 */
export function formatLinkPoint(point) {
  const normalized = normalizePoint(point)
  if (normalized === undefined) return '—'
  return `(${normalized.map((value) => value.toFixed(3)).join(', ')})`
}

/** 刚度数值的紧凑写法：`1e6` / `0.5` / `1000`（与视口对话框同一口径）。 */
export function formatStiffnessNumber(value) {
  if (typeof value !== 'number' || !Number.isFinite(value)) return '—'
  if (value === 0) return '0'
  const magnitude = Math.abs(value)
  if (magnitude >= 1e4 || magnitude < 1e-3) {
    return value
      .toExponential()
      .replace('e+', 'e')
      .replace('e-0', 'e-')
  }
  return String(value)
}

/** 树/属性面板的刚度摘要：只列非零分量（全 0 时明确说"不连接"）。 */
export function linkStiffnessSummary(link) {
  const stiffness = Array.isArray(link?.stiffness) ? link.stiffness : []
  const parts = []
  for (const [index, spec] of LINK_AXES.entries()) {
    const value = finiteNumber(stiffness[index])
    if (value === undefined || value === 0) continue
    parts.push(`${spec.key}=${formatStiffnessNumber(value)} ${spec.unit}`)
  }
  return parts.length === 0
    ? t('workbench.link.no-stiffness')
    : parts.join(' · ')
}

/** 树条目用的紧凑坐标：`(0, 0, 0)`（默认 248px 左栏放不下三位小数）。 */
export function formatLinkPointCompact(point) {
  const normalized = normalizePoint(point)
  if (normalized === undefined) return '—'
  return `(${normalized.map((value) => String(Object.is(value, -0) ? 0 : value)).join(', ')})`
}

/**
 * 模型树条目副标题：**刚度摘要在前**，两端坐标在后。
 *
 * 顺序不是随意：左栏宽度有限，刚度摘要（`k3=1e6 N/m`）是用户扫这一行的
 * 主要目的，坐标用于定位。完整文本（三位小数 + 全部非零分量）同时放在行的
 * `title` 悬停提示里，截断不丢信息。
 */
export function linkTreeDetail(link) {
  const positions = Array.isArray(link?.positions) ? link.positions : []
  const first = formatLinkPointCompact(positions[0])
  const second = formatLinkPointCompact(positions[1])
  return t('workbench.link.detail', {
    first,
    second,
    summary: linkStiffnessSummary(link),
  })
}

/** 模型树条目主标题：`连接 #12`（名称另由调用方附加）。 */
export function linkTreeLabel(link) {
  const id = finiteNumber(link?.id)
  return t('workbench.link.label', { id: id === undefined ? '?' : String(id) })
}

/**
 * 属性面板的 6 行刚度：带单位，0 显示为"不连接"。
 *
 * 返回 `{axis, kind, unit, value, notConnected}`，由面板决定怎么排版；
 * 面板不自己判断 0（"0 就是不连接"只写在契约一处）。
 */
export function linkStiffnessRows(link) {
  const stiffness = Array.isArray(link?.stiffness) ? link.stiffness : []
  return LINK_AXES.map((spec, index) => {
    const value = finiteNumber(stiffness[index])
    const notConnected = value === undefined || value === 0
    return {
      axis: spec.axis,
      kind: spec.kind,
      unit: spec.unit,
      notConnected,
      value: notConnected ? t('workbench.link.not-connected') : `${formatStiffnessNumber(value)} ${spec.unit}`,
    }
  })
}

/**
 * 从**服务端派生 warning 清单**里取出属于某条 Link 的告警。
 *
 * 这是属性面板显示 `link-dangling-endpoint` 的**唯一**来源：不接收文档，
 * 也不按几何推断（变截面桩号处的中间结点客户端本来就看不到）。
 *
 * 匹配条件是服务端给出的结构化 `linkId`（`examples/bio-demo-web/src/
 * derived-warnings.ts` 在传输边界从派生 warning 的固定前缀解析）。没有
 * `linkId` 的 warning（旧宿主 / 解析失败）**不**挂到某条连接上：宁可少显示，
 * 也不把别的连接的诊断贴到这一条。
 *
 * @param {readonly {code?:unknown, message?:unknown, linkId?:unknown}[] | undefined} warnings
 *   快照/编辑响应里的 `warnings`；`undefined` = 读不到
 * @param {unknown} linkId 当前选中的 Link id
 * @returns {{code:string, message:string, linkId?:number, end?:string}[]}
 *   空数组 = 没有属于这条 Link 的 warning（或清单读不到）
 */
export function linkWarnings(warnings, linkId) {
  if (!Array.isArray(warnings)) return []
  const id = finiteNumber(linkId)
  if (id === undefined) return []
  return warnings.filter(
    (warning) => warning?.code === 'link-dangling-endpoint' && warning.linkId === id,
  )
}

/** 深拷贝一条 Link（跨包事件只传值；接收方改不动面板里的文档对象）。 */
function copyLink(link) {
  const positions = Array.isArray(link?.positions) ? link.positions : []
  const stiffness = Array.isArray(link?.stiffness) ? link.stiffness : []
  return {
    ...(finiteNumber(link?.id) === undefined ? {} : { id: finiteNumber(link.id) }),
    ...(typeof link?.name === 'string' ? { name: link.name } : {}),
    positions: positions.map((point) =>
      Array.isArray(point) ? [point[0], point[1], point[2]] : point,
    ),
    stiffness: stiffness.map((value) => value),
  }
}

function defaultWindow() {
  return typeof globalThis === 'object' ? globalThis.window : undefined
}

/**
 * 请求打开连接的刚度对话框（模型树点击 / 属性面板「编辑刚度…」）。
 *
 * @returns {boolean} 是否被视口接住
 */
/** 锁定时的可读提示（树/属性面板共用；删除与编辑都走这里）。 */
function notifyLocked(view, action) {
  const message = blockedNotice(action)
  try {
    view?.api?.notify?.(message, 'info')
  } catch {
    // 通知条不可用：返回值已经告诉调用方"没做"。
  }
}

export function requestLinkEdit(view, link, targetWindow = defaultWindow()) {
  // 编辑连接要保存到文档：锁定期间先拦住，别打开一个永远存不进去的窗口。
  if (!canEditModel(view, 'dialog-save')) {
    notifyLocked(view, 'dialog-save')
    return false
  }
  const id = finiteNumber(link?.id)
  if (id === undefined || id <= 0) return false
  if (
    targetWindow !== null &&
    targetWindow !== undefined &&
    typeof targetWindow.dispatchEvent === 'function' &&
    typeof CustomEvent === 'function'
  ) {
    const detail = { link: copyLink(link), handled: false }
    targetWindow.dispatchEvent(new CustomEvent(LINK_EDIT_EVENT, { detail }))
    if (detail.handled === true) return true
  }
  view?.api?.notify?.(t('workbench.link.edit-unavailable'), 'error')
  return false
}

/**
 * 请求删除连接。**二次确认在这里做**（与荷载/工况删除同一约定：宿主有
 * `api.confirm` 就用它，否则退回 `globalThis.confirm`；两者都没有时按允许处理）。
 */
export function requestLinkDelete(view, link, targetWindow = defaultWindow()) {
  if (!canEditModel(view, 'tree-delete')) {
    notifyLocked(view, 'tree-delete')
    return false
  }
  const id = finiteNumber(link?.id)
  if (id === undefined || id <= 0) return false
  let accepted = true
  const confirm = resolveConfirm(view)
  if (confirm !== undefined) {
    // 确认框本身抛错（宿主实现缺陷）时**不删**：删除不可逆，宁可这次没删。
    try {
      accepted = confirm(t('workbench.link.delete-confirm', { id: String(id) })) === true
    } catch {
      accepted = false
    }
  }
  if (!accepted) return false
  if (
    targetWindow !== null &&
    targetWindow !== undefined &&
    typeof targetWindow.dispatchEvent === 'function' &&
    typeof CustomEvent === 'function'
  ) {
    const detail = { id, handled: false }
    targetWindow.dispatchEvent(new CustomEvent(LINK_DELETE_EVENT, { detail }))
    if (detail.handled === true) return true
  }
  view?.api?.notify?.(t('workbench.link.delete-unavailable'), 'error')
  return false
}

/** 宿主注入的 confirm 优先；没有就退回浏览器原生（与 case-tree 同一约定）。 */
function resolveConfirm(view) {
  if (typeof view?.api?.confirm === 'function') return view.api.confirm
  if (typeof globalThis.confirm === 'function') return (message) => globalThis.confirm(message)
  return undefined
}
