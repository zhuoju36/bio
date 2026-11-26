/**
 * 通用编组（ADR-0035）的四个**编辑对话框**：新建 / 重命名 / 删除 / 加入·移出。
 *
 * ## 为什么一个文件、四个入口、共用一套骨架
 *
 * 四个动作的形态几乎是同一个：一句说明 + 一个输入（名称，或"加入哪个组"的
 * 下拉）+ 确定 / 取消。分开写四份会漂移出四种按钮顺序与四种错误展示；这里由
 * `openGroupDialog` 统一建窗，`mode` 只决定字段与提交动作。
 *
 * ## 写文档走 `source.saveGroup()`
 *
 * 与材料 / 截面 / 荷载对话框同一架构：客户端不缓存、不改文档，写入口是服务端
 * `service.edit()`（撤销栈、`struct/document-changed`、与求解互斥都在那一侧）。
 * `saveGroup` 由 `examples/bio-demo-web/public/struct-workbench-bridge.js` 桥到
 * `POST /api/struct/groups`，返回值统一为 `{ ok, … } / { ok:false, error }`。
 *
 * ## 失败不关窗
 *
 * 服务端拒绝（锁定 422、成员已删除、文档不自洽）的原因要显示在**当前窗口**
 * 里，用户改一下就能重试；关窗再弹 toast 会丢掉刚输入的名称。
 *
 * ## 锁定态
 *
 * 对话框本身不判断锁：命令的 `enabled()` 已经在锁定态禁用入口（并给出解锁
 * 路径）；这里仍可能在打开后被锁（另一个窗口点了锁定），所以提交失败时会原样
 * 显示服务端的 422 文案，而不是假装成功。
 */

import { t } from './i18n.js'
import { createDialogKit } from './load-editor-dialog.js'

/** 对话框 id：同一动作只开一个窗口（`api.openDialog` 的契约）。 */
export const GROUP_DIALOG_IDS = Object.freeze({
  create: 'struct.group.create',
  rename: 'struct.group.rename',
  delete: 'struct.group.delete',
  assign: 'struct.group.assign',
  unassign: 'struct.group.unassign',
})

/** 对话框缺省尺寸（CSS px）：单字段表单不需要两栏。 */
const DIALOG_WIDTH = 460
const DIALOG_HEIGHT = 260

function messageOf(error) {
  return error instanceof Error ? error.message : String(error)
}

/** 编组名前后的空白统一裁掉；空名在对话框内就地报错，不发请求。 */
function normalizedName(value) {
  return typeof value === 'string' ? value.trim() : ''
}

/**
 * 打开一个编组编辑窗口（内部入口）。
 *
 * @param {object} api 客户端插件 facade（必须有 `openDialog`）
 * @param {{
 *   mode: 'create'|'rename'|'delete'|'assign'|'unassign',
 *   title: string,
 *   source?: object,
 *   group?: object,
 *   groups?: readonly object[],
 *   memberIds?: readonly number[],
 *   initialName?: string,
 *   onSaved?: () => void,
 *   onError?: (message: string) => void,
 * }} options
 * @returns {Promise<{ ok: boolean, id?: number } | undefined>}
 */
async function openGroupDialog(api, options) {
  if (api === null || typeof api !== 'object' || typeof api.openDialog !== 'function') {
    api?.notify?.(t('workbench.group.dialog-unavailable'), 'error')
    return undefined
  }
  const source = options.source
  if (typeof source?.saveGroup !== 'function') {
    api.notify?.(t('workbench.group.save-unavailable'), 'error')
    return undefined
  }

  let settled = false
  let resolveDone
  const done = new Promise((resolve) => {
    resolveDone = resolve
  })
  let handle
  try {
    handle = api.openDialog({
      id: GROUP_DIALOG_IDS[options.mode],
      title: options.title,
      width: DIALOG_WIDTH,
      height: DIALOG_HEIGHT,
      // 关闭时把等待方放行（返回 undefined = 取消），调用方不会永远挂着。
      onClose: () => {
        if (settled) return
        settled = true
        resolveDone(undefined)
      },
    })
  } catch (error) {
    api.notify?.(t('workbench.group.dialog-open-failed', { message: messageOf(error) }), 'error')
    return undefined
  }

  const doc = handle.body.ownerDocument ?? handle.root.ownerDocument
  const kit = createDialogKit(api, doc)
  const root = kit.element('div', `group-dialog-root group-dialog-${options.mode}`)
  handle.body.append(root)

  const lead = kit.element('p', 'group-dialog-lead', options.lead ?? '')
  root.append(lead)

  let nameInput = null
  let selectInput = null
  if (options.mode === 'create' || options.mode === 'rename') {
    nameInput = kit.text({
      value: options.initialName ?? '',
      className: 'group-dialog-name',
      placeholder: t('workbench.group.name-placeholder'),
      onInput: () => {
        field.setError('')
      },
    })
    nameInput.native.dataset.field = 'group-name'
    const field = kit.field({
      label: t('workbench.group.name'),
      control: nameInput,
      className: 'group-dialog-name-field',
    })
    nameInput.native.value = options.initialName ?? ''
    root.append(field.element)
  }
  if (options.mode === 'assign' || options.mode === 'unassign') {
    const groups = Array.isArray(options.groups) ? options.groups : []
    const selectOptions = groups.map((group) => ({
      value: String(group.id),
      label: `${String(group.name ?? `#${group.id}`)}（${String(group.memberCount ?? 0)}）`,
    }))
    selectInput = kit.select({
      options: selectOptions,
      value: selectOptions[0]?.value,
      className: 'group-dialog-select',
    })
    selectInput.native.dataset.field = 'group-target'
    const field = kit.field({
      label: t('workbench.group.target'),
      control: selectInput,
      className: 'group-dialog-target-field',
    })
    root.append(field.element)
  }

  const status = kit.element('p', 'group-dialog-status')
  status.hidden = true
  root.append(status)

  const setStatus = (message) => {
    const text = typeof message === 'string' ? message : ''
    status.textContent = text
    status.hidden = text === ''
  }

  const cancel = kit.button({
    label: t('dialog.cancel'),
    className: 'group-dialog-cancel',
    variant: 'secondary',
    onClick: () => {
      if (settled) return
      settled = true
      handle?.close?.()
      resolveDone(undefined)
    },
  })
  const confirmLabel =
    options.mode === 'delete'
      ? t('workbench.group.delete-confirm')
      : options.mode === 'create'
        ? t('workbench.group.create-confirm')
        : options.mode === 'rename'
          ? t('workbench.group.rename-confirm')
          : options.mode === 'assign'
            ? t('workbench.group.assign-confirm')
            : t('workbench.group.unassign-confirm')
  const confirm = kit.button({
    label: confirmLabel,
    className: 'group-dialog-confirm is-primary',
    variant: options.mode === 'delete' ? 'danger' : 'primary',
    onClick: () => {
      void submit()
    },
  })
  confirm.element.dataset.action = `group-${options.mode}-confirm`
  handle.footer.append(cancel.element, confirm.element)

  let submitting = false

  async function submit() {
    if (submitting || settled) return
    const group = options.group
    if (nameInput !== null) {
      const name = normalizedName(nameInput.native.value)
      if (name === '') {
        setStatus(t('workbench.group.name-required'))
        nameInput.setInvalid(true)
        return
      }
      nameInput.setInvalid(false)
    }
    const payload =
      options.mode === 'create'
        ? {
            action: 'create',
            group: { name: normalizedName(nameInput.native.value) },
            memberIds: options.memberIds ?? [],
          }
        : options.mode === 'rename'
          ? {
              action: 'update',
              id: group?.id,
              group: { name: normalizedName(nameInput.native.value) },
            }
          : options.mode === 'delete'
            ? { action: 'remove', id: group?.id }
            : {
                action: options.mode,
                id: Number(selectInput?.native.value),
                memberIds: options.memberIds ?? [],
              }

    submitting = true
    confirm.setDisabled(true)
    setStatus('')
    try {
      const result = await source.saveGroup(payload)
      if (result?.ok === true) {
        settled = true
        handle?.close?.()
        const notes = Array.isArray(result.notes) ? result.notes.filter(Boolean) : []
        api.notify?.(
          notes.length > 0 ? notes.join('；') : t('workbench.group.saved'),
          'info',
        )
        options.onSaved?.()
        resolveDone({ ok: true, id: result.id })
        return
      }
      const message =
        typeof result?.error?.message === 'string' && result.error.message !== ''
          ? result.error.message
          : t('workbench.group.save-rejected')
      setStatus(message)
      options.onError?.(message)
    } catch (error) {
      const message = t('workbench.group.save-failed', { message: messageOf(error) })
      setStatus(message)
      options.onError?.(message)
    } finally {
      submitting = false
      confirm.setDisabled(false)
    }
  }

  // 名称输入框里按 Enter = 确定：单字段表单的常见预期，不用去够底部按钮。
  onEnter(nameInput, () => {
    void submit()
  })
  selectInput?.focus?.()
  nameInput?.focus?.()
  nameInput?.native?.select?.()

  return done
}

/** 给文本输入挂 Enter 提交；没有原生输入 / 没有 addEventListener 时静默跳过。 */
function onEnter(input, handler) {
  const native = input?.native
  if (native === null || native === undefined || typeof native.addEventListener !== 'function') {
    return
  }
  native.addEventListener('keydown', (event) => {
    if (event?.key === 'Enter') {
      event.preventDefault?.()
      handler()
    }
  })
}

/* ─────────────────────────── 四个公开入口 ─────────────────────────── */

/**
 * 新建编组：从当前选中构件建组（无选中 = 空组）。
 *
 * 默认名「编组 N」由调用方算好（`suggestGroupName`），打开时全选，用户直接
 * 输入即可覆盖。
 */
export function openCreateGroupDialog(api, options = {}) {
  const memberIds = Array.isArray(options.memberIds) ? options.memberIds : []
  return openGroupDialog(api, {
    mode: 'create',
    title: t('workbench.group.create-title'),
    source: options.source,
    memberIds,
    initialName: options.initialName ?? t('workbench.group.default-name', { index: 1 }),
    lead:
      memberIds.length > 0
        ? t('workbench.group.create-lead', { count: memberIds.length })
        : t('workbench.group.create-lead-empty'),
    onSaved: options.onSaved,
  })
}

/** 重命名：只改名称，成员与 membership 原样保留（服务端 update 是部分补丁）。 */
export function openRenameGroupDialog(api, options = {}) {
  const group = options.group
  return openGroupDialog(api, {
    mode: 'rename',
    title: t('workbench.group.rename-title'),
    source: options.source,
    group,
    initialName: typeof group?.name === 'string' ? group.name : '',
    lead: t('workbench.group.rename-lead'),
    onSaved: options.onSaved,
  })
}

/** 删除：说明成员保留、只解除关联，并要求确认（默认按钮是取消）。 */
export function openDeleteGroupDialog(api, options = {}) {
  const group = options.group
  const count = Number.isFinite(options.memberCount) ? options.memberCount : 0
  return openGroupDialog(api, {
    mode: 'delete',
    title: t('workbench.group.delete-title'),
    source: options.source,
    group,
    lead: t('workbench.group.delete-lead', {
      name: String(group?.name ?? ''),
      count,
    }),
    onSaved: options.onSaved,
  })
}

/** 把当前选中构件加入某个已有显式编组。 */
export function openAssignGroupDialog(api, options = {}) {
  const memberIds = Array.isArray(options.memberIds) ? options.memberIds : []
  return openGroupDialog(api, {
    mode: 'assign',
    title: t('workbench.group.assign-title'),
    source: options.source,
    groups: options.groups ?? [],
    memberIds,
    lead: t('workbench.group.assign-lead', { count: memberIds.length }),
    onSaved: options.onSaved,
  })
}

/** 把当前选中构件从某个编组移出（构件本身保留）。 */
export function openUnassignGroupDialog(api, options = {}) {
  const memberIds = Array.isArray(options.memberIds) ? options.memberIds : []
  return openGroupDialog(api, {
    mode: 'unassign',
    title: t('workbench.group.unassign-title'),
    source: options.source,
    groups: options.groups ?? [],
    memberIds,
    lead: t('workbench.group.unassign-lead', { count: memberIds.length }),
    onSaved: options.onSaved,
  })
}
