/**
 * 连接（Link）在**模型树 / 属性面板**里的纯函数与跨包请求。
 *
 * ## 为什么这里有一份和 `bio-plugin-struct/client/link.js` 相似的代码
 *
 * 两个客户端插件互不依赖（换 profile 时可能只装其中一个），而连接的
 * "悬空端点"判定与刚度摘要两边都要用。共享代码需要新增跨包 import /
 * 新包，都会把"可单独装配"这个前提打掉；所以这里保留一份**同规则**的
 * 小实现，并在测试里锁定与派生一致的判定（只被该 Link 引用 + 无构件 +
 * 无支座 → `link-dangling-endpoint`）。
 *
 * ## 树/属性面板怎么改文档
 *
 * 不直接 POST：连接的写入口与刚度对话框都在 `bio-plugin-struct`（视口插件），
 * 这里只派发窗口事件 `bio:struct-link-edit` / `bio:struct-link-delete`。
 * `detail.handled` 由接住的一方置 true；没有视口时如实提示"当前没有连接编辑器"，
 * 而不是点一下什么都不发生。
 */

import { t } from './i18n.js'

/** 结点合并容差（米），与契约包 / 派生同值。 */
const NODE_TOLERANCE = 1e-6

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

function nodeKey(point) {
  const normalized = normalizePoint(point)
  if (normalized === undefined) return undefined
  return normalized.map((value) => Math.round(value / NODE_TOLERANCE)).join(',')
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

/** 构件端点的结点键（非 Link 单元提供的刚度）。与视口插件的判定同规则。 */
function memberNodeKeys(member) {
  const keys = []
  if (member === null || typeof member !== 'object') return keys
  const corners = Array.isArray(member.corners) ? member.corners : []
  if (corners.length > 0) {
    for (const corner of corners) {
      const key = nodeKey(corner)
      if (key !== undefined) keys.push(key)
    }
    return keys
  }
  const points = Array.isArray(member.points) ? member.points : []
  if (points.length === 0) return keys
  const first = nodeKey(points[0])
  if (first !== undefined) keys.push(first)
  if (points.length > 1) {
    const last = nodeKey(points[points.length - 1])
    if (last !== undefined) keys.push(last)
  }
  return keys
}

function supportedNodeKeys(document) {
  const keys = new Set()
  const members = Array.isArray(document?.members) ? document.members : []
  const byId = new Map()
  for (const member of members) {
    if (member !== null && typeof member === 'object' && Number.isInteger(member.id)) {
      byId.set(member.id, member)
    }
  }
  for (const support of Array.isArray(document?.supports) ? document.supports : []) {
    if (support === null || typeof support !== 'object') continue
    const target = support.target
    if (target === null || typeof target !== 'object') continue
    const member = byId.get(target.member)
    if (member === undefined) continue
    const points = Array.isArray(member.points) ? member.points : []
    const point = target.end === 'i' ? points[0] : points[points.length - 1]
    const key = nodeKey(point)
    if (key !== undefined) keys.add(key)
  }
  return keys
}

/**
 * 悬空端点：按 `derive.ts` 的判定重算（端点只被该 Link 引用、无构件、无支座）。
 *
 * 已知边界与视口插件同一份说明：变截面桩号处的中间结点看不到，可能多报。
 */
export function danglingLinkWarnings(document, link) {
  const positions = Array.isArray(link?.positions) ? link.positions : []
  if (positions.length !== 2) return []
  const first = normalizePoint(positions[0])
  const second = normalizePoint(positions[1])
  if (first === undefined || second === undefined) return []
  const firstKey = nodeKey(first)
  const secondKey = nodeKey(second)
  if (firstKey === undefined || secondKey === undefined) return []
  if (firstKey === secondKey) return []

  const memberKeys = new Set()
  for (const member of Array.isArray(document?.members) ? document.members : []) {
    for (const key of memberNodeKeys(member)) memberKeys.add(key)
  }
  const supportKeys = supportedNodeKeys(document)

  const otherLinkRefs = new Map()
  for (const candidate of Array.isArray(document?.links) ? document.links : []) {
    if (candidate === null || typeof candidate !== 'object') continue
    if (candidate.id === link?.id) continue
    const candidatePositions = Array.isArray(candidate.positions) ? candidate.positions : []
    if (candidatePositions.length !== 2) continue
    const keys = new Set(
      [nodeKey(candidatePositions[0]), nodeKey(candidatePositions[1])].filter(
        (key) => key !== undefined,
      ),
    )
    for (const key of keys) otherLinkRefs.set(key, (otherLinkRefs.get(key) ?? 0) + 1)
  }

  const warnings = []
  for (const [end, key, point] of [
    ['i', firstKey, first],
    ['j', secondKey, second],
  ]) {
    if (memberKeys.has(key) || supportKeys.has(key)) continue
    if ((otherLinkRefs.get(key) ?? 0) > 0) continue
    warnings.push({
      code: 'link-dangling-endpoint',
      end,
      point,
      message: t('workbench.link.dangling', {
        linkId: finiteNumber(link?.id) ?? '?',
        end,
        point: formatLinkPoint(point),
      }),
    })
  }
  return warnings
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
export function requestLinkEdit(view, link, targetWindow = defaultWindow()) {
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
