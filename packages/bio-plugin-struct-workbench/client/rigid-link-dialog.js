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
import { bindLockedButton, dialogLockReason, dialogLocked } from './lock-rules.js'

import { createDialogKit, ensureDialogFormStyles, messageOf } from './load-editor-dialog.js'
import { resolveConfirm } from './dialog-confirm.js'
import { documentNodesOf } from './nodes.js'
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
/**
 * 可作刚性连接端点的锚点 = 文档里的全部 joint。
 *
 * v7 的 joint 就是持久身份：刚性连接直接引用 `master` / `slave` 两个 joint id，
 * 对话框下拉值就是 joint id（字符串形式，供 `<select>` 使用）。显示坐标从
 * `document.joints` 取；不再把坐标当成身份（同坐标两个结点会选错对象）。
 *
 * @param {object | null | undefined} document
 * @returns {Array<{ key: string, id: number, label: string, point: readonly number[], kind: string }>}
 */
export function rigidLinkAnchors(document) {
  const anchors = []
  for (const node of documentNodesOf(document).nodes) {
    if (!Number.isInteger(node.id) || node.id <= 0) continue
    if (!Array.isArray(node.point)) continue
    const kind =
      node.memberIds.length > 0 ? 'member' : node.linkIds.length > 0 ? 'link' : 'isolated'
    anchors.push({
      key: String(node.id),
      id: node.id,
      label: t('workbench.auto.f990b42c32', { p0: String(node.id) }),
      point: [node.point[0], node.point[1], node.point[2]],
      kind,
    })
  }
  return anchors
}

/**
 * 对话框草稿 → `saveRigidLink` 的请求体（v7：两端是 joint id）。
 *
 * 抽成纯函数是为了可测：对话框本体依赖 DOM，而"提交的是 masterJoint / slaveJoint
 * 还是 positions"正是本任务要钉住的契约。
 *
 * @param {{editing: boolean, id?: number, master: number, slave: number,
 *   name?: string, dofs?: number}} input
 * @returns {object}
 */
export function buildRigidLinkSaveBody(input) {
  const name = typeof input?.name === 'string' && input.name.trim() !== '' ? input.name.trim() : undefined
  const dofs = typeof input?.dofs === 'number' ? input.dofs : undefined
  if (input?.editing === true) {
    return {
      action: 'update',
      id: input.id,
      patch: {
        // 清空名称 = 显式 null（`undefined` 会被 JSON.stringify 丢掉，等于不改）。
        name: name === undefined ? null : name,
        masterJoint: input.master,
        slaveJoint: input.slave,
        dofs: dofs === undefined ? null : dofs,
      },
    }
  }
  return {
    action: 'create',
    rigidLink: {
      masterJoint: input?.master,
      slaveJoint: input?.slave,
      ...(name === undefined ? {} : { name }),
      ...(dofs === undefined ? {} : { dofs }),
    },
  }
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
 *   store?: object,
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
      t('workbench.auto.4cbd4d998a') +
        t('workbench.auto.62da9a3502'),
      'error',
    )
    return undefined
  }

  let document = {}
  try {
    document = source.document()
  } catch (error) {
    api.notify?.(t('workbench.auto.6fe6b556db', { p0: messageOf(error) }), 'error')
    return undefined
  }
  const anchors = rigidLinkAnchors(document)
  if (anchors.length < 2) {
    api.notify?.(
      t('workbench.auto.f7daa3df82') +
        t('workbench.auto.32226437c7'),
      'error',
    )
    return undefined
  }

  const editing = options.rigidLink !== null && typeof options.rigidLink === 'object'
  const link = editing ? options.rigidLink : undefined
  const anchorFor = (jointId) => {
    if (typeof jointId !== 'number' || !Number.isInteger(jointId)) return undefined
    return anchors.find((candidate) => candidate.id === jointId)
  }

  // v7 刚性连接两端就是 joint id，直接按 id 预选；不必回头按坐标找身份。
  const masterInitial = anchorFor(link?.master) ?? anchors[0]
  const slaveInitial =
    anchorFor(link?.slave) ?? anchors.find((candidate) => candidate !== masterInitial)

  let draft = {
    name: typeof link?.name === 'string' ? link.name : '',
    master: masterInitial?.key ?? '',
    slave: slaveInitial?.key ?? '',
    dofs: rigidLinkMaskOptionValue(link),
  }
  let dirty = false
  let closed = false
  let saving = false
  let stopSaveLock = () => {}

  const handle = openWorkbenchDialog(api, {
    id: RIGID_LINK_DIALOG_ID,
    title: editing ? t('workbench.auto.01cc022859', { p0: String(link?.id ?? '?') }) : t('workbench.auto.723f312783'),
    ...DIALOG_SIZE,
    onBeforeClose: () => {
      if (!dirty || closed) return true
      // P155：确认统一走平台消息对话框（api.ui.confirm）；异步守卫由平台等待。
      const confirm = resolveConfirm(api, options.confirm)
      if (confirm === undefined) return true
      return confirm(t('workbench.auto.b91824502c'), {
        title: t('workbench.auto.89815dec0d'),
        detail: t('workbench.auto.d57c42ec45'),
        confirmLabel: t('workbench.auto.42b87380f4'),
        tone: 'danger',
      })
    },
    onClose: () => {
      stopSaveLock()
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
  stopSaveLock = bindLockedButton(saveButton, options.store).stop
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
        message: t('workbench.auto.71d0eaf8bd'),
      })
    }
    const { explicit, touchesSolid } = effectiveMask()
    if (explicit !== undefined && touchesSolid && (explicit & 0b111000) !== 0) {
      list.push({
        field: 'rigid-link-dofs',
        message:
          t('workbench.auto.2e16bd7d97') +
          t('workbench.auto.eb6d5d3e4d'),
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
    const maskLabel = t('workbench.rigid-link.effective-mask', {
      mask: String(mask),
      labels: rigidLinkDofLabels(mask).join('/') || t('workbench.rigid-link.mask-none'),
    })
    solidNote.textContent = touchesSolid
      ? maskLabel + t('workbench.auto.69489629a1') + t('workbench.auto.f96560baa6')
      : maskLabel + t('workbench.rigid-link.frame-frame-rigid')
    const enabled = !saving && list.length === 0
    saveButton.setDisabled(!enabled)
    saveButton.setLabel(saving ? t('workbench.dialog.submitting') : t('dialog.ok'))
    statusLine.textContent = dirty ? t('workbench.auto.9326c33ca7') : ''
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
    if (dialogLocked(options.store)) {
      errorLine.element.hidden = false
      errorLine.update(dialogLockReason(options.store), 'error')
      return false
    }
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
    // v7：两端是 joint id（`masterJoint` / `slaveJoint`），坐标只用于显示。
    const body = buildRigidLinkSaveBody({
      editing,
      ...(editing ? { id: link.id } : {}),
      master: master.id,
      slave: slave.id,
      name: draft.name,
      ...(dofs === undefined ? {} : { dofs }),
    })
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
        t('workbench.auto.2884b41fca')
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
    api.setStatus?.(t('workbench.auto.df11335a48'))
    if (closeAfter) handle.close()
    return true
  }

  refresh()
  return handle
}
