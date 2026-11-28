/**
 * 刚性连接（P5.2 / ADR-0040）在**模型树 / 属性面板**里的纯函数与写入口。
 *
 * ## 掩码口径只写一处
 *
 * 文档只存可选的 `dofs`；**有效掩码**由"任一端是否落在体块上"决定：
 * 实体没有转动刚度 → 默认 3 个平动；框架-框架 → 默认 6 个自由度。
 * 树行、属性面板、对话框都调 {@link effectiveRigidLinkMask}，避免
 * "树里显示 6、对话框按 3 提交"这类漂移。服务端（文档校验 / 派生）用同一
 * 判据，客户端这一份只为**显示**与对话框默认值，不做权威判定。
 *
 * ## 为什么端点不按"构件类别"存
 *
 * 与 Link 一样，刚性连接的两端是**坐标**：文档层没有结点实体，坐标按
 * `nodeKey` 容差落到已派生结点。这里按文档几何反查"坐标落在哪类构件上"，
 * 仅用于默认掩码与提示；实际合法性由服务端校验（`rigid-link-anchor-missing`）。
 */

import { t } from './i18n.js'
import { requireConfirm, resolveConfirm as resolveConfirmFrom } from './dialog-confirm.js'

import { blockedNotice, canEditModel } from './model-lock.js'
import { nodeKey } from './nodes.js'
import { openRigidLinkDialog } from './rigid-link-dialog.js'

/** 6 个自由度的键（与文档掩码位序一致：bit0 = UX … bit5 = RZ）。 */
export const RIGID_LINK_DOF_KEYS = Object.freeze(['ux', 'uy', 'uz', 'rx', 'ry', 'rz'])

/** 掩码位 → 显示名（`UX`/`UY`/`UZ`/`RX`/`RY`/`RZ`）。 */
export function rigidLinkDofLabels(mask) {
  if (typeof mask !== 'number' || !Number.isInteger(mask)) return []
  const labels = []
  for (const [index, key] of RIGID_LINK_DOF_KEYS.entries()) {
    if ((mask & (1 << index)) !== 0) labels.push(key.toUpperCase())
  }
  return labels
}

/** 默认掩码：任一端落在体块上 → 3 平动，否则 6 自由度。 */
export function defaultRigidLinkDofs(touchesSolid) {
  return touchesSolid ? 0b111 : 0b111111
}

function finitePoint(value) {
  if (
    !Array.isArray(value) ||
    value.length !== 3 ||
    !value.every((component) => typeof component === 'number' && Number.isFinite(component))
  ) {
    return undefined
  }
  return [value[0], value[1], value[2]]
}

/** 坐标三位小数：`(1.000, 0.000, 0.000)`。 */
export function formatRigidLinkPoint(point) {
  const normalized = finitePoint(point)
  if (normalized === undefined) return '—'
  return `(${normalized.map((value) => value.toFixed(3)).join(', ')})`
}

/** 坐标落在哪类构件的锚点上（`solid` / `frame` / `surface` / `unknown`）。 */
export function rigidLinkEndpointKind(document, point) {
  const normalized = finitePoint(point)
  if (normalized === undefined) return 'unknown'
  let key
  try {
    key = nodeKey(normalized)
  } catch {
    return 'unknown'
  }
  const same = (candidate) => {
    const value = finitePoint(candidate)
    if (value === undefined) return false
    try {
      return nodeKey(value) === key
    } catch {
      return false
    }
  }
  let result = 'unknown'
  const members = Array.isArray(document?.members) ? document.members : []
  for (const member of members) {
    if (member?.kind === 'solid') {
      const vertices = Array.isArray(member.vertices) ? member.vertices : []
      if (vertices.some((vertex) => same(vertex))) return 'solid'
    }
    if (member?.kind === 'frame') {
      const points = Array.isArray(member.points) ? member.points : []
      if (points.length > 0 && (same(points[0]) || same(points[points.length - 1]))) result = 'frame'
    }
    if (member?.kind === 'surface') {
      const corners = Array.isArray(member.corners) ? member.corners : []
      if (corners.some((corner) => same(corner))) result = 'surface'
    }
  }
  return result
}

/** 有效掩码（显式 `dofs` 优先；否则按端点类型默认）。 */
export function effectiveRigidLinkMask(link, document) {
  const explicit = link?.dofs
  if (typeof explicit === 'number' && Number.isInteger(explicit) && explicit > 0) return explicit
  const positions = Array.isArray(link?.positions) ? link.positions : []
  const touchesSolid =
    rigidLinkEndpointKind(document, positions[0]) === 'solid' ||
    rigidLinkEndpointKind(document, positions[1]) === 'solid'
  return defaultRigidLinkDofs(touchesSolid)
}

/** 掩码摘要：`6 自由度（UX/UY/UZ/RX/RY/RZ）` / `3 平动（UX/UY/UZ）`。 */
export function rigidLinkDofSummary(mask) {
  const labels = rigidLinkDofLabels(mask)
  if (labels.length === 0) return t('workbench.rigid-link.no-dof')
  const head =
    labels.length === 6
      ? t('workbench.rigid-link.six-dof')
      : labels.length === 3 && !labels.some((label) => label.startsWith('R'))
        ? t('workbench.rigid-link.three-translation')
        : t('workbench.rigid-link.custom-dof', { count: String(labels.length) })
  return `${head}（${labels.join('/')}）`
}

/** 树行主标题：`刚性连接 #12`。 */
export function rigidLinkTreeLabel(link) {
  const id = typeof link?.id === 'number' ? link.id : '?'
  return t('workbench.rigid-link.label', { id: String(id) })
}

/**
 * 树行副标题：**自由度摘要在前**、两端坐标在后（与 Link 行同一取舍：
 * 左栏宽度有限，用户扫这一行主要看"绑了几个自由度"）。
 */
export function rigidLinkTreeDetail(link, document) {
  const positions = Array.isArray(link?.positions) ? link.positions : []
  return t('workbench.rigid-link.detail', {
    dofs: rigidLinkDofSummary(effectiveRigidLinkMask(link, document)),
    first: formatRigidLinkPoint(positions[0]),
    second: formatRigidLinkPoint(positions[1]),
  })
}

/** 从派生 warning 清单里取属于某条刚性连接的告警（按服务端边界解析的 `rigidLinkId`）。 */
export function rigidLinkWarnings(warnings, linkId) {
  if (!Array.isArray(warnings)) return []
  if (typeof linkId !== 'number' || !Number.isInteger(linkId)) return []
  return warnings.filter(
    (warning) =>
      warning?.code === 'rigid-link-solid-rotation-not-transferred' &&
      warning.rigidLinkId === linkId,
  )
}

function defaultWindow() {
  return typeof globalThis === 'object' ? globalThis.window : undefined
}

function resolveConfirm(view) {
  // 旧的宿主注入（同步）优先；P155 起宿主通过 api.ui.confirm 提供统一消息对话框。
  return resolveConfirmFrom(view?.api)
}

/** 当前数据源（`api.structWorkbench`）；没有就返回 undefined。 */
function sourceOf(view) {
  const source = view?.api?.structWorkbench
  return source !== null && typeof source === 'object' ? source : undefined
}

/**
 * 打开"新建 / 编辑刚性连接"对话框。
 *
 * 新建时从模型树的「刚性连接」空组操作进来（`rigidLink` 省略）。
 *
 * @returns {boolean} 是否成功打开
 */
export function requestRigidLinkEdit(view, link, targetWindow = defaultWindow()) {
  if (!canEditModel(view, 'dialog-save')) {
    try {
      view?.api?.notify?.(blockedNotice('dialog-save'), 'info')
    } catch {
      // 通知条不可用：返回值已经说明没打开。
    }
    return false
  }
  if (view?.api === null || typeof view?.api?.openDialog !== 'function') {
    view?.api?.notify?.('刚性连接编辑器不可用：当前宿主没有对话框能力。', 'error')
    return false
  }
  const handle = openRigidLinkDialog(view.api, {
    ...(sourceOf(view) === undefined ? {} : { source: sourceOf(view) }),
    ...(link === undefined ? {} : { rigidLink: link }),
    onSaved: () => {
      // 保存后通过 document-changed（SSE）重画树 / 属性面板；这里不直接改本地文档。
      view?.refresh?.()
    },
  })
  void targetWindow
  return handle !== undefined
}

/** 删除一条刚性连接（模型树行右侧「删除」；二次确认）。 */
export async function requestRigidLinkDelete(view, link, targetWindow = defaultWindow()) {
  void targetWindow
  if (!canEditModel(view, 'tree-delete')) {
    try {
      view?.api?.notify?.(blockedNotice('tree-delete'), 'info')
    } catch {
      // 同上。
    }
    return false
  }
  const id = typeof link?.id === 'number' ? link.id : undefined
  if (id === undefined || !Number.isInteger(id) || id <= 0) return false
  // P155：确认统一走宿主消息对话框；拿不到确认能力时**不删**并报错。
  const accepted = await requireConfirm(
    view?.api,
    resolveConfirm(view),
    t('workbench.rigid-link.delete-confirm', { id: String(id) }),
    { title: '删除刚性连接', detail: '可以用撤销恢复。', confirmLabel: '删除', tone: 'danger' },
  )
  if (!accepted) return false
  const source = sourceOf(view)
  if (source === undefined || typeof source.saveRigidLink !== 'function') {
    view?.api?.notify?.(
      '删除刚性连接需要宿主提供写入口（缺 source.saveRigidLink）；请确认宿主已升级。',
      'error',
    )
    return false
  }
  void (async () => {
    try {
      const result = await source.saveRigidLink({ action: 'remove', id })
      if (result?.ok === true) {
        view?.api?.notify?.(t('workbench.rigid-link.deleted', { id: String(id) }), 'info')
        view?.refresh?.()
        return
      }
      const message = result?.issues?.[0]?.message ?? result?.error?.message ?? '删除失败：服务端没有给出原因。'
      view?.api?.notify?.(message, 'error')
    } catch (error) {
      view?.api?.notify?.(`删除刚性连接失败：${error instanceof Error ? error.message : String(error)}`, 'error')
    }
  })()
  return true
}
