/**
 * **刚性连接对话框**（P5.2 / ADR-0040）：新建 / 编辑一条 MPC 式的自由度相等约束。
 *
 * ## 为什么两端用**已有锚点下拉**而不是在画布上拾取
 *
 * 文档层结点是派生产物：刚性连接的两端必须落在**已派生结点**上（构件端点 /
 * 体块顶点 / Link 端点），派生不会为孤立端点新建结点（那样两端没有刚度，
 * MPC 等于没连）。下拉里只列这些真实锚点，用户选完就是合法目标；
 * 在画布上自由拾取会把"点在面上"这种无结点坐标写进文档，保存后派生才失败。
 *
 * ## 默认掩码
 *
 * - 任一端落在**体块**上 → 3 个平动（实体没有转动刚度，`u_slave = u_master`
 *   只对平动有意义；绑转动既不传弯矩、也没有实体侧刚度）；
 * - 否则 → 6 个自由度（框架-框架刚接）。
 *
 * "自动"就是**省略 `dofs`**，由文档 / 派生 / 服务端按同一条规则解释；
 * 显式选 6 或 3 才写进文档。这样"改端点类型"不会留下一个过期的掩码。
 *
 * ## 实体-框架的局限必须写在界面上
 *
 * 实体-框架的 MPC 只能绑平动：`addRigidLink` 只做自由度相等、不含刚臂
 * `θ × r` 项，实体也没有转动刚度承接弯矩。属性面板 / 本对话框都明确写出
 * 这一点，避免用户把"绑了 6 个自由度"误读成"刚接传弯矩"。
 */

import { canOpenDialog, openWorkbenchDialog } from './dialog-open.js'
import { t } from './i18n.js'

import { createDialogKit, ensureDialogFormStyles, messageOf } from './load-editor-dialog.js'
import { resolveConfirm } from './dialog-confirm.js'
import { nodeKey } from './nodes.js'
import {
  RIGID_LINK_DOF_KEYS,
  defaultRigidLinkDofs,
  effectiveRigidLinkMask,
  formatRigidLinkPoint,
  rigidLinkDofLabels,
} from './rigid-link-model.js'

/** 对话框稳定 id（平台据此保证单实例 + 记忆位置）。 */
export const RIGID_LINK_DIALOG_ID = 'struct-workbench.model.rigid-link'

const DIALOG_SIZE = { size: 'wide', height: 520 }

/** 一个可选锚点：`{ key, label, point, kind }`。 */
export function rigidLinkAnchors(document) {
  const anchors = []
  const seen = new Set()
  const push = (point, label, kind) => {
    if (
      !Array.isArray(point) ||
      point.length !== 3 ||
      !point.every((value) => typeof value === 'number' && Number.isFinite(value))
    ) {
      return
    }
    let key
    try {
      key = nodeKey([point[0], point[1], point[2]])
    } catch {
      return
    }
    // 同一结点上的锚点只留第一条：选哪个都落到同一个派生结点，列两遍只会让下拉变长。
    if (seen.has(key)) return
    seen.add(key)
    anchors.push({ key, label, point: [point[0], point[1], point[2]], kind })
  }
  const members = Array.isArray(document?.members) ? document.members : []
  for (const member of members) {
    if (member?.kind === 'solid') {
      const vertices = Array.isArray(member.vertices) ? member.vertices : []
      for (const [index, vertex] of vertices.entries()) {
        push(vertex, `体块 #${String(member.id)} 顶点 ${index + 1}`, 'solid')
      }
      continue
    }
    if (member?.kind === 'frame') {
      const points = Array.isArray(member.points) ? member.points : []
      if (points.length >= 2) {
        push(points[0], `构件 #${String(member.id)} i 端`, 'frame')
        push(points[points.length - 1], `构件 #${String(member.id)} j 端`, 'frame')
      }
      continue
    }
    if (member?.kind === 'surface') {
      const corners = Array.isArray(member.corners) ? member.corners : []
      for (const [index, corner] of corners.entries()) {
        push(corner, `面 #${String(member.id)} 角点 ${index + 1}`, 'surface')
      }
    }
  }
  const links = Array.isArray(document?.links) ? document.links : []
  for (const link of links) {
    const positions = Array.isArray(link?.positions) ? link.positions : []
    for (const [index, position] of positions.entries()) {
      push(position, `Link #${String(link.id)} 端点 ${index + 1}`, 'link')
    }
  }
  return anchors
}

/** 掩码 → 界面选项值（`auto` / `mask:63` / `mask:7` / `mask:N`）。 */
export function rigidLinkMaskOptionValue(link) {
  const mask = link?.dofs
  if (typeof mask !== 'number' || !Number.isInteger(mask)) return 'auto'
  return `mask:${String(mask)}`
}

/** 由选项值构造请求体的 `dofs` 字段（`auto` → 省略）。 */
export function rigidLinkMaskPayload(value) {
  if (typeof value !== 'string' || !value.startsWith('mask:')) return undefined
  const mask = Number(value.slice('mask:'.length))
  return Number.isInteger(mask) && mask > 0 ? mask : undefined
}

/**
 * 打开刚性连接对话框。
 *
 * @param {object} api 客户端插件 facade（`openDialog` 必需）
 * @param {{
 *   source?: object,
 *   rigidLink?: object,
 *   onSaved?: (id: number) => void,
 *   confirm?: (message: string) => boolean,
 * }} [options]
 */
export function openRigidLinkDialog(api, options = {}) {
  if (!canOpenDialog(api)) {
    throw new Error('openRigidLinkDialog 需要对话框能力（api.openDialogShell / api.openDialog）：请在客户端插件 facade 上转发平台对话框能力。')
  }
  const source =
    options.source ??
    (api.structWorkbench !== null && typeof api.structWorkbench === 'object'
      ? api.structWorkbench
      : undefined)
  if (source === undefined || typeof source.saveRigidLink !== 'function') {
    api.notify?.(
      '刚性连接：当前宿主没有提供写入口（缺 source.saveRigidLink）。' +
        '请确认宿主已升级 /api/struct/rigid-links。',
      'error',
    )
    return undefined
  }

  let document = {}
  try {
    document = source.document()
  } catch (error) {
    api.notify?.(`刚性连接窗口打不开：${messageOf(error)}`, 'error')
    return undefined
  }
  const anchors = rigidLinkAnchors(document)
  if (anchors.length < 2) {
    api.notify?.(
      '文档里可作刚性连接端点的锚点不足 2 个：请先建构件 / 体块（或 Link），' +
        '刚性连接的两端必须落在已有节点上。',
      'error',
    )
    return undefined
  }

  const editing = options.rigidLink !== null && typeof options.rigidLink === 'object'
  const link = editing ? options.rigidLink : undefined
  const anchorFor = (point) => {
    if (!Array.isArray(point)) return undefined
    let key
    try {
      key = nodeKey([point[0], point[1], point[2]])
    } catch {
      return undefined
    }
    return anchors.find((candidate) => candidate.key === key)
  }

  const masterInitial = anchorFor(link?.positions?.[0]) ?? anchors[0]
  const slaveInitial =
    anchorFor(link?.positions?.[1]) ?? anchors.find((candidate) => candidate !== masterInitial)

  let draft = {
    name: typeof link?.name === 'string' ? link.name : '',
    master: masterInitial?.key ?? '',
    slave: slaveInitial?.key ?? '',
    dofs: rigidLinkMaskOptionValue(link),
  }
  let dirty = false
  let closed = false
  let saving = false

  const handle = openWorkbenchDialog(api, {
    id: RIGID_LINK_DIALOG_ID,
    title: editing ? `编辑刚性连接 #${String(link?.id ?? '?')}` : '新建刚性连接',
    ...DIALOG_SIZE,
    onBeforeClose: () => {
      if (!dirty || closed) return true
      // P155：确认统一走平台消息对话框（api.ui.confirm）；异步守卫由平台等待。
      const confirm = resolveConfirm(api, options.confirm)
      if (confirm === undefined) return true
      return confirm('刚性连接还没有保存，确定关闭？', {
        title: '未保存的刚性连接',
        detail: '关闭会丢弃这次编辑；已经保存的连接不受影响。',
        confirmLabel: '放弃编辑',
        tone: 'danger',
      })
    },
    onClose: () => {
      closed = true
    },
  })
  const doc = handle.body.ownerDocument ?? handle.root.ownerDocument
  const kit = createDialogKit(api, doc)
  ensureDialogFormStyles(api, doc)
  const root = kit.element('div', 'bio-dialog-form bio-dialog-form--scroll bio-dialog-form--padded rigid-link-root')

  const anchorOptions = anchors.map((anchor) => ({
    value: anchor.key,
    label: `${anchor.label}${formatRigidLinkPoint(anchor.point)}`,
  }))
  const nameInput = kit.text({ className: 'rigid-link-name', value: draft.name })
  const masterSelect = kit.select({ className: 'rigid-link-master', options: anchorOptions, value: draft.master })
  const slaveSelect = kit.select({ className: 'rigid-link-slave', options: anchorOptions, value: draft.slave })
  const dofsSelect = kit.select({
    className: 'rigid-link-dofs',
    options: [
      { value: 'auto', label: t('workbench.rigid-link.dofs-auto') },
      { value: 'mask:63', label: t('workbench.rigid-link.dofs-all') },
      { value: 'mask:7', label: t('workbench.rigid-link.dofs-translation') },
    ],
    value: draft.dofs,
  })
  const nameField = kit.field({ label: t('workbench.rigid-link.name'), control: nameInput, row: true })
  const masterField = kit.field({
    label: t('workbench.rigid-link.master'),
    control: masterSelect,
    row: true,
  })
  const slaveField = kit.field({
    label: t('workbench.rigid-link.slave'),
    control: slaveSelect,
    row: true,
  })
  const dofsField = kit.field({
    label: t('workbench.rigid-link.dofs'),
    control: dofsSelect,
    row: true,
  })
  const scopeNote = kit.note('rigid-link-scope-note', t('workbench.rigid-link.scope-note'))
  const solidNote = kit.note('rigid-link-solid-note', '', 'warn')
  solidNote.hidden = true
  const errorLine = kit.status({ text: '', tone: 'error', className: 'rigid-link-error' })
  errorLine.element.hidden = true
  const statusLine = kit.note('rigid-link-status', '')
  root.append(
    nameField.element,
    masterField.element,
    slaveField.element,
    dofsField.element,
    scopeNote,
    solidNote,
    errorLine.element,
    statusLine,
  )
  handle.body.append(root)

  // P155：焦点给正文第一个输入（不是标题栏的 ✕），Enter 提交简单表单。
  handle.focusInitial?.()
  handle.setOnSubmit?.(() => {
    void save(true)
  })

  const footer = doc.createElement('div')
  footer.className = 'bio-dialog-footer-actions'
  const cancelButton = kit.button({
    label: t('dialog.cancel'),
    className: 'rigid-link-cancel',
    onClick: () => handle.close(),
  })
  const saveButton = kit.button({
    label: t('dialog.ok'),
    className: 'rigid-link-save',
    variant: 'primary',
    onClick: () => {
      void save(true)
    },
  })
  footer.append(cancelButton.element, saveButton.element)
  handle.footer.append(footer)

  const currentAnchor = (key) => anchors.find((anchor) => anchor.key === key)

  function effectiveMask() {
    const master = currentAnchor(draft.master)
    const slave = currentAnchor(draft.slave)
    const touchesSolid = master?.kind === 'solid' || slave?.kind === 'solid'
    const explicit = rigidLinkMaskPayload(draft.dofs)
    return { mask: explicit ?? defaultRigidLinkDofs(touchesSolid), explicit, touchesSolid }
  }

  function errors() {
    const list = []
    if (draft.master === '' || draft.slave === '') {
      list.push({ field: 'rigid-link-endpoints', message: t('workbench.rigid-link.endpoints-required') })
    } else if (draft.master === draft.slave) {
      list.push({
        field: 'rigid-link-endpoints',
        message: `两端选的是同一个节点：自连接 u = u 无作用。共用节点本来就是刚接，不需要再建刚性连接。`,
      })
    }
    const { explicit, touchesSolid } = effectiveMask()
    if (explicit !== undefined && touchesSolid && (explicit & 0b111000) !== 0) {
      list.push({
        field: 'rigid-link-dofs',
        message:
          '有一端是体块，却显式绑定了转动自由度：实体没有转动刚度，这**不会传递弯矩**，仍等价于铰接。' +
          '请改成「只平动 3」或「自动」。',
      })
    }
    return list
  }

  function refresh() {
    const list = errors()
    const first = list[0]
    errorLine.element.hidden = first === undefined
    errorLine.update(first?.message ?? '', 'error')
    const { mask, touchesSolid } = effectiveMask()
    solidNote.hidden = !touchesSolid
    solidNote.textContent = touchesSolid
      ? `当前有效掩码 ${String(mask)}（${rigidLinkDofLabels(mask).join('/') || '无'}）：` +
        '实体-框架的刚性连接**只能约束平动**，不产生弯矩传递（实体无转动刚度）。' +
        '设计假定是刚接时，弯矩需要多点运动学 MPC（θ = (u_a − u_b)/h）。'
      : `当前有效掩码 ${String(mask)}（${rigidLinkDofLabels(mask).join('/') || '无'}）：框架-框架的 6 自由度刚接。`
    const enabled = !saving && list.length === 0
    saveButton.setDisabled(!enabled)
    saveButton.setLabel(saving ? t('workbench.dialog.submitting') : t('dialog.ok'))
    statusLine.textContent = dirty ? '未保存' : ''
  }

  nameInput.native.addEventListener('input', () => {
    draft.name = nameInput.value
    dirty = true
    refresh()
  })
  masterSelect.native.addEventListener('change', () => {
    draft.master = masterSelect.value
    dirty = true
    refresh()
  })
  slaveSelect.native.addEventListener('change', () => {
    draft.slave = slaveSelect.value
    dirty = true
    refresh()
  })
  dofsSelect.native.addEventListener('change', () => {
    draft.dofs = dofsSelect.value
    dirty = true
    refresh()
  })

  async function save(closeAfter) {
    if (saving) return false
    if (errors().length > 0) {
      refresh()
      return false
    }
    saving = true
    refresh()
    const master = currentAnchor(draft.master)
    const slave = currentAnchor(draft.slave)
    if (master === undefined || slave === undefined) return false
    const dofs = rigidLinkMaskPayload(draft.dofs)
    const body = editing
      ? {
          action: 'update',
          id: link.id,
          patch: {
            name: draft.name.trim() === '' ? null : draft.name.trim(),
            positions: [master.point, slave.point],
            // `undefined` = 不修改；`null` = 回到自动。edit 时用户选 auto 必须发 null。
            dofs: dofs === undefined ? null : dofs,
          },
        }
      : {
          action: 'create',
          rigidLink: {
            positions: [master.point, slave.point],
            ...(draft.name.trim() === '' ? {} : { name: draft.name.trim() }),
            ...(dofs === undefined ? {} : { dofs }),
          },
        }
    let result
    try {
      result = await source.saveRigidLink(body)
    } catch (error) {
      result = { ok: false, error: { message: messageOf(error) } }
    }
    saving = false
    if (result === null || typeof result !== 'object' || result.ok !== true) {
      const message =
        result?.error?.message ??
        (Array.isArray(result?.issues) && result.issues[0]?.message) ??
        '保存失败，但服务端没有给出原因。'
      errorLine.element.hidden = false
      errorLine.update(message, 'error')
      refresh()
      return false
    }
    dirty = false
    const id = typeof result.id === 'number' ? result.id : link?.id
    options.onSaved?.(id)
    if (typeof source.reload === 'function') {
      try {
        await source.reload()
      } catch {
        // 刷新失败不掩盖保存成功；SSE 会再刷新一次。
      }
    }
    api.setStatus?.('刚性连接已保存')
    if (closeAfter) handle.close()
    return true
  }

  refresh()
  return handle
}
