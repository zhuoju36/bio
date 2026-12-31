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
import { requireConfirm, resolveConfirm as resolveConfirmFrom } from './dialog-confirm.js'
import {
  linkPropertyOf,
  linkPropertySummaryRows,
  linkPropertyTypeLabel,
} from './link-property-model.js'
import { blockedNotice, canEditModel } from './model-lock.js'
import { guardDialogEntry } from './lock-rules.js'
import { jointPointOf, memberJointIds, membersById } from './nodes.js'
import { toDisplayAngle } from './units.js'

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
export function linkTreeDetail(document, link) {
  const positions = linkJointPoints(document, link)
  const first = formatLinkPointCompact(positions[0])
  const second =
    link?.linkGround === true || memberJointIds(link).length === 1
      ? t('workbench.link.ground-label')
      : formatLinkPointCompact(positions[1])
  const summary =
    typeof link?.linkPropertyId === 'string' && link.linkPropertyId !== ''
      ? (linkPropertyBriefText(document, link) ?? linkStiffnessSummary(link))
      : linkStiffnessSummary(link)
  return t('workbench.link.detail', {
    first,
    second,
    summary,
  })
}

/**
 * 按 id 找 Link：v7 把 Link 并入 `members`（`kind: 'link'`）。
 *
 * v6 的独立 `document.links` 已取消；调用方不要再遍历 `document.links`。
 */
export function linkMemberById(document, id) {
  const member = membersById(document).get(id)
  return member?.kind === 'link' ? member : undefined
}

/**
 * Link 两端的坐标（v7 由 `members[].joints` → `document.joints` 解析）。
 *
 * 返回 `[p0, p1]`；引用缺失 / 坐标坏掉的端给 `undefined`（格式化函数显示 `—`），
 * 不猜坐标。与 v6 的 `link.positions` 同序：`[0]` master、`[1]` slave。
 */
export function linkJointPoints(document, link) {
  const joints = memberJointIds(link)
  return [jointPointOf(document, joints[0]), jointPointOf(document, joints[1])]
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

/* ─────────────── v10 Link 构件字段（ADR-0100）的只读显示 ─────────────── */

/** Link 的 β（弧度存储）显示文本：与构件 β 同一显示口径（度）。 */
export function linkBetaText(link) {
  return typeof link?.beta === 'number' && Number.isFinite(link.beta)
    ? toDisplayAngle(link.beta)
    : toDisplayAngle(0)
}

/** Link 的显式局部轴行：`x (...) · y (...)`；未给出返回 undefined（不显示空行）。 */
export function linkAxesText(link) {
  const axes = link?.linkAxes
  if (axes === null || typeof axes !== 'object') return undefined
  const x = formatLinkPoint(axes.x)
  const y = formatLinkPoint(axes.y)
  if (x === '—' || y === '—') return undefined
  return `${t('workbench.link.link-axes-x')} ${x} · ${t('workbench.link.link-axes-y')} ${y}`
}

/** 1-joint 落地 Link 的说明；两结点返回 undefined。 */
export function linkGroundText(link) {
  const joints = memberJointIds(link)
  if (link?.linkGround === true || joints.length === 1) {
    return t('workbench.link.ground-yes')
  }
  return undefined
}

/**
 * Link 属性（`linkPropertyId` → `document.linkProperties`）的显示行。
 *
 * 只有 `linkPropertyId` 存在时才走属性库；没有引用时返回 `undefined`，调用方
 * 继续显示 legacy 六刚度（兼容旧文档 / 旧构造）。
 */
export function linkPropertyRowsOf(document, link) {
  const id = typeof link?.linkPropertyId === 'string' ? link.linkPropertyId : ''
  if (id === '') return undefined
  const property = linkPropertyOf(document, id)
  if (property === undefined) {
    return [
      {
        label: t('workbench.link.property'),
        value: t('workbench.link.property-missing', { id }),
      },
    ]
  }
  return linkPropertySummaryRows(property).map((row) => ({ label: row.label, value: row.value }))
}

/** Link 属性 / legacy 刚度的一句话摘要（模型树用）。 */
export function linkPropertyBriefText(document, link) {
  const id = typeof link?.linkPropertyId === 'string' ? link.linkPropertyId : ''
  if (id === '') return undefined
  const property = linkPropertyOf(document, id)
  if (property === undefined) return t('workbench.link.property-missing', { id })
  return `${t('workbench.link.property')}：${String(property.name ?? id)}（${linkPropertyTypeLabel(property.type)}）`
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

/**
 * 深拷贝一条 Link（跨包事件只传值；接收方改不动面板里的文档对象）。
 *
 * 视口编辑对话框仍收 v6 的 `positions`，所以 v7 的 `joints` 在这里换算成坐标
 * （编辑端点本阶段未切）。id / name / stiffness 原样保留。
 */
function copyLink(document, link) {
  const positions = linkJointPoints(document, link)
  const stiffness = Array.isArray(link?.stiffness) ? link.stiffness : []
  const axes = link?.linkAxes
  return {
    ...(finiteNumber(link?.id) === undefined ? {} : { id: finiteNumber(link.id) }),
    ...(typeof link?.name === 'string' ? { name: link.name } : {}),
    positions: positions.map((point) =>
      Array.isArray(point) ? [point[0], point[1], point[2]] : point,
    ),
    stiffness: stiffness.map((value) => value),
    ...(typeof link?.beta === 'number' && Number.isFinite(link.beta) ? { beta: link.beta } : {}),
    ...(axes !== null &&
    typeof axes === 'object' &&
    normalizePoint(axes.x) !== undefined &&
    normalizePoint(axes.y) !== undefined
      ? {
          linkAxes: {
            x: normalizePoint(axes.x),
            y: normalizePoint(axes.y),
          },
        }
      : {}),
    ...(link?.linkGround === true ? { linkGround: true } : {}),
    ...(typeof link?.linkPropertyId === 'string' && link.linkPropertyId !== ''
      ? { linkPropertyId: link.linkPropertyId }
      : {}),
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
  // 锁定期间仍可打开查看连接设置；视口侧提交按钮会随锁禁用。求解中继续
  // 在入口等待（文档冻结）。
  if (
    !guardDialogEntry(view, 'dialog-save', (message, kind) => {
      view?.api?.notify?.(message, kind)
    })
  ) {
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
    const detail = { link: copyLink(view?.document, link), handled: false }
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
export async function requestLinkDelete(view, link, targetWindow = defaultWindow()) {
  if (!canEditModel(view, 'tree-delete')) {
    notifyLocked(view, 'tree-delete')
    return false
  }
  const id = finiteNumber(link?.id)
  if (id === undefined || id <= 0) return false
  // P155：确认统一走宿主消息对话框；拿不到确认能力时**不删**并报错。
  const accepted = await requireConfirm(
    view?.api,
    resolveConfirm(view),
    t('workbench.link.delete-confirm', { id: String(id) }),
    { title: '删除连接', detail: '可以用撤销恢复。', confirmLabel: '删除', tone: 'danger' },
  )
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
  // 旧的宿主注入（同步）优先；P155 起宿主通过 api.ui.confirm 提供统一消息对话框。
  return resolveConfirmFrom(view?.api)
}
