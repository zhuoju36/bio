/**
 * 「按组赋值…」对话框（P7.3）。
 *
 * ## 语义
 *
 * 选一个**显式编组** → 选一个属性（截面 / 材料 / 端部释放 / 面行为）→ 选目标值
 * → 一次性应用到该组全部**适用**成员。写文档走服务端
 * `POST /api/struct/groups/batch-assign`：一条 `store.transaction` = 一步撤销；
 * 不适用的构件由服务端逐根如实返回（`updated` / `skipped`），界面把两条数字都
 * 显示出来。
 *
 * ## 为什么不在客户端做"适用构件"过滤
 *
 * 适用规则要按**文档校验口径**判断（显式 `kind` 的截面用途、旧文档截面两用、
 * 体块不引用截面……），客户端标签那套"显示口径"不等于"能不能写"。规则只写在
 * 服务端 `batchFieldSkipReason` 一处，界面只显示服务端返回的真实结果——
 * 两边各算一份必然出现"界面说改 3 根、服务端只改 2 根"。
 *
 * ## 失败不关窗
 *
 * 与编组对话框同一约定：锁定 422 / 空组 / 值非法都在窗口内显示原因，用户改一下
 * 就能重试；关窗再弹 toast 会丢掉刚选好的值与组。
 */

import { canOpenDialog, openWorkbenchDialog } from './dialog-open.js'
import { t } from './i18n.js'
import { createDialogKit } from './load-editor-dialog.js'

/** 对话框稳定 id。 */
export const GROUP_BATCH_DIALOG_ID = 'struct.group.batch-assign'

/**
 * 行内表单的标签列 / 控件宽（CSS px）。
 *
 * 「编组」「属性」「目标值」都是 2–3 字短标签，按 96px 一列对齐；下拉按
 * 内容给宽——编组选项带成员数（`名称（N 根）`），取比材料更宽的包络。
 * 释放勾选行用 FormRow 的标签列，与上面三行控件左边缘对齐。
 */
const GROUP_BATCH_LABEL_WIDTH = 96
const GROUP_BATCH_GROUP_WIDTH = 280
const GROUP_BATCH_FIELD_WIDTH = 200
const GROUP_BATCH_VALUE_WIDTH = 260

/** 可选属性（顺序即下拉顺序）。 */
export const GROUP_BATCH_FIELD_OPTIONS = Object.freeze([
  { value: 'sectionId', labelKey: 'workbench.group.batch.field.section' },
  { value: 'materialId', labelKey: 'workbench.group.batch.field.material' },
  { value: 'releases', labelKey: 'workbench.group.batch.field.releases' },
  { value: 'surface', labelKey: 'workbench.group.batch.field.surface' },
])

/** 面刚度行为（与文档契约 `SURFACE_BEHAVIORS` 同一组值）。 */
export const GROUP_BATCH_SURFACE_BEHAVIORS = Object.freeze(['shell', 'plate', 'membrane', 'none'])

/** 端部释放自由度（与 `RELEASE_DOFS` 同一组值 / 顺序）。 */
export const GROUP_BATCH_RELEASE_DOFS = Object.freeze(['ux', 'uy', 'uz', 'rx', 'ry', 'rz'])

/**
 * 由对话框状态造请求里的 `value`（纯函数，便于钉住"空释放 = 清空"）。
 *
 * @param {'sectionId'|'materialId'|'releases'|'surface'} field
 * @param {{
 *   sectionId?: unknown, materialId?: unknown, behavior?: unknown,
 *   iDofs?: readonly string[], jDofs?: readonly string[],
 * }} state
 * @returns {unknown}
 */
export function batchAssignValue(field, state = {}) {
  if (field === 'sectionId') return Number(state.sectionId)
  if (field === 'materialId') return Number(state.materialId)
  if (field === 'surface') return { behavior: String(state.behavior ?? 'shell') }
  const valid = (dofs) =>
    GROUP_BATCH_RELEASE_DOFS.filter((dof) => Array.isArray(dofs) && dofs.includes(dof))
  const i = valid(state.iDofs)
  const j = valid(state.jDofs)
  // 两端都空 = 清除释放（服务端按"删除字段"写，不写 `{i:[],j:[]}`）。
  return { ...(i.length === 0 ? {} : { i }), ...(j.length === 0 ? {} : { j }) }
}

/**
 * 服务端结果 → 一句可读回执：改了几根、跳了几根、为什么。
 *
 * `skipped` 最多列前 3 种原因（逐根列会在 toast 里刷屏；完整清单在响应里）。
 */
export function batchAssignSummary(result) {
  if (result === null || typeof result !== 'object' || result.ok !== true) return ''
  const updated = Number.isFinite(result.updated) ? result.updated : 0
  const skipped = Array.isArray(result.skipped) ? result.skipped : []
  const reasons = []
  for (const entry of skipped) {
    const reason = `${entry?.reason ?? ''}`
    if (reason !== '' && !reasons.includes(reason)) reasons.push(reason)
  }
  if (skipped.length === 0) return t('workbench.group.batch.summary', { updated })
  return t('workbench.group.batch.summary-skipped', {
    updated,
    skipped: skipped.length,
    reasons: reasons.slice(0, 3).join('；'),
  })
}

function messageOf(error) {
  return error instanceof Error ? error.message : String(error)
}

/**
 * 焦点放到正文第一个输入 / 下拉，而不是 FormRow 标签后的「?」按钮。
 *
 * 同 assign-dialogs：平台 `focusInitial()` 选中的是 DOM 里第一个可聚焦元素，
 * help 按钮排在控件前面；落在「?」上时 Esc 会被 tooltip 吃掉，对话框不关，
 * 还会误触全局"清空选择"。
 */
function focusFirstControl(root) {
  // 单测的 DOM 替身只有 append/remove 等最小面，不实现 querySelector；
  // 这里静默跳过——真实浏览器一定有，测试不需要焦点。
  if (root === null || root === undefined || typeof root.querySelector !== 'function') return
  const control = root.querySelector('input:not([type="hidden"]), select, textarea')
  if (control === null || typeof control.focus !== 'function') return
  control.focus({ preventScroll: true })
}

/**
 * 打开「按组赋值…」对话框。
 *
 * @param {object} api 客户端插件 facade（必须有 `openDialog`）
 * @param {{
 *   source?: object,
 *   document?: object,       // 当前文档（组 / 截面 / 材料清单）
 *   group?: object,          // 默认选中的组
 *   groups?: readonly object[],
 *   onSaved?: () => void,
 * }} [options]
 * @returns {Promise<{ ok: boolean } | undefined>}
 */
export async function openGroupBatchAssignDialog(api, options = {}) {
  if (!canOpenDialog(api)) {
    api?.notify?.(t('workbench.group.dialog-unavailable'), 'error')
    return undefined
  }
  const source = options.source
  if (typeof source?.batchAssignGroup !== 'function') {
    api.notify?.(t('workbench.group.batch-unavailable'), 'error')
    return undefined
  }
  const document = options.document ?? (typeof source.document === 'function' ? source.document() : undefined)
  const groups = Array.isArray(options.groups)
    ? options.groups
    : Array.isArray(document?.groups)
      ? document.groups.filter(
          (group) => group !== null && typeof group === 'object' && group.membership === 'explicit',
        )
      : []
  if (groups.length === 0) {
    api.notify?.(t('workbench.group.batch-no-groups'), 'info')
    return undefined
  }

  let settled = false
  let resolveDone
  const done = new Promise((resolve) => {
    resolveDone = resolve
  })
  let handle
  try {
    handle = openWorkbenchDialog(api, {
      id: GROUP_BATCH_DIALOG_ID,
      title: t('workbench.group.batch-title'),
      // 高度交给对话框的 auto 档位：正文没有依赖定高的图表 / 滚动区，
      // 释放模式会额外长出两行勾选，写死 480 只会在短表单下留大片空白。
      size: 'standard',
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
  const root = kit.element('div', 'group-batch-root')
  handle.body.append(root)

  // P155：焦点给正文第一个输入（不是标题栏的 ✕），Enter 提交简单表单。
  handle.focusInitial?.()
  handle.setOnSubmit?.(() => {
    void submit()
  })
  // 「选组 → 属性 → 值 → 一步撤销」是对话框级说明，保留在正文首行：它是两行
  // 文案，放标题下的 description 会被单行省略号截断（520px 档实测）。
  root.append(kit.note('group-dialog-lead', t('workbench.group.batch-lead')))

  const status = kit.element('p', 'group-dialog-status')
  status.hidden = true
  const setStatus = (message) => {
    const text = typeof message === 'string' ? message : ''
    status.textContent = text
    status.hidden = text === ''
  }

  /* ── 组 ─────────────────────────────────────────────────────── */
  const groupOptions = groups.map((group) => ({
    value: String(group.id),
    label: t('workbench.group.batch.group-option', {
      name: String(group.name ?? `#${group.id}`),
      count: countMembers(document, group.id),
    }),
  }))
  const preferred = options.group?.id
  const groupSelect = kit.select({
    className: 'group-batch-group',
    options: groupOptions,
    width: GROUP_BATCH_GROUP_WIDTH,
    value:
      preferred !== undefined && groupOptions.some((option) => option.value === String(preferred))
        ? String(preferred)
        : groupOptions[0]?.value,
  })
  const groupField = kit.field({
    label: t('workbench.group.batch.group'),
    control: groupSelect,
    row: true,
    labelWidth: GROUP_BATCH_LABEL_WIDTH,
  })
  root.append(groupField.element)
  // 成员数随下拉变化，是**状态回显**而非字段说明：留在正文一行 note。
  // 塞进 FormRow 的 hint 会被 96px 标签列压成 4 行小字（实测），反而更难读。
  const groupHint = kit.note('group-batch-hint', '')
  root.append(groupHint)
  const refreshGroupHint = () => {
    const id = Number(groupSelect.value)
    const group = groups.find((candidate) => Number(candidate.id) === id)
    groupHint.textContent = t('workbench.group.batch.group-hint', {
      name: String(group?.name ?? `#${id}`),
      count: countMembers(document, id),
    })
  }
  refreshGroupHint()

  /* ── 属性 ───────────────────────────────────────────────────── */
  const fieldSelect = kit.select({
    className: 'group-batch-field',
    options: GROUP_BATCH_FIELD_OPTIONS.map((option) => ({
      value: option.value,
      label: t(option.labelKey),
    })),
    value: 'sectionId',
    width: GROUP_BATCH_FIELD_WIDTH,
  })
  root.append(
    kit.field({
      label: t('workbench.group.batch.field'),
      control: fieldSelect,
      row: true,
      labelWidth: GROUP_BATCH_LABEL_WIDTH,
    }).element,
  )

  /* ── 目标值（随属性重建） ───────────────────────────────────── */
  const valueHost = kit.element('div', 'group-batch-value')
  root.append(valueHost)

  // 两类截面共享 id 空间、各自独立（ADR-0045）：下拉里按类别分组列出，
  // 混合编组里落在另一类上的构件会被服务端逐个报告（不是静默跳过）。
  const frameSections = Array.isArray(document?.frameSections) ? document.frameSections : []
  const surfaceSections = Array.isArray(document?.surfaceSections) ? document.surfaceSections : []
  const materials = Array.isArray(document?.materials) ? document.materials : []
  const sectionOptions = [
    ...frameSections.map((section) => ({ section, surface: false })),
    ...surfaceSections.map((section) => ({ section, surface: true })),
  ].map(({ section, surface }) => ({
    value: String(section.id),
    label: t('workbench.group.batch.section-option', {
      id: String(section.id),
      name: String(section.name ?? ''),
      kind: surface
        ? t('workbench.group.batch.section-surface')
        : t('workbench.group.batch.section-frame'),
    }),
  }))
  const materialOptions = materials.map((material) => ({
    value: String(material.id),
    label: `#${String(material.id)} ${String(material.name ?? '')}`,
  }))

  let controls = { section: null, material: null, behavior: null, iDofs: [], jDofs: [] }

  /** 端部释放的两个复选框行（i 端 / j 端），返回 `{ i, j }` 取值回调。 */
  const releaseRows = () => {
    const rows = {}
    for (const end of ['i', 'j']) {
      const inputs = []
      const boxes = []
      for (const dof of GROUP_BATCH_RELEASE_DOFS) {
        const box = kit.checkbox({
          label: dof,
          className: `group-batch-release-${end}-${dof}`,
        })
        inputs.push({ dof, box })
        boxes.push(box.element)
      }
      // 勾选组走 Toolbar（横向 flex + gap）；行本身仍是 FormRow，标签列与
      // 上面「编组 / 属性 / 目标值」对齐。释放语义是解释，收进「?」。
      const group = kit.toolbar({
        className: `group-batch-releases-${end}`,
        children: boxes,
      })
      valueHost.append(
        kit.field({
          label: t(`workbench.group.batch.end.${end}`),
          control: { element: group.element },
          row: true,
          labelWidth: GROUP_BATCH_LABEL_WIDTH,
          help: t('workbench.group.batch.releases-hint'),
        }).element,
      )
      rows[end] = inputs.map((entry) => ({
        dof: entry.dof,
        get checked() {
          return entry.box.checked === true
        },
      }))
    }
    return {
      get(end) {
        return (rows[end] ?? []).filter((entry) => entry.checked).map((entry) => entry.dof)
      },
    }
  }

  let releases = null
  const renderValue = () => {
    valueHost.replaceChildren()
    controls = { section: null, material: null, behavior: null, iDofs: [], jDofs: [] }
    releases = null
    const field = fieldSelect.value
    if (field === 'sectionId') {
      controls.section = kit.select({
        className: 'group-batch-section',
        options: sectionOptions,
        value: sectionOptions[0]?.value,
        width: GROUP_BATCH_VALUE_WIDTH,
      })
      valueHost.append(
        kit.field({
          label: t('workbench.group.batch.value'),
          control: controls.section,
          row: true,
          labelWidth: GROUP_BATCH_LABEL_WIDTH,
        }).element,
      )
      if (sectionOptions.length === 0) {
        valueHost.append(kit.note('group-batch-empty-sections', t('workbench.group.batch.no-sections')))
      }
      return
    }
    if (field === 'materialId') {
      controls.material = kit.select({
        className: 'group-batch-material',
        options: materialOptions,
        value: materialOptions[0]?.value,
        width: GROUP_BATCH_VALUE_WIDTH,
      })
      valueHost.append(
        kit.field({
          label: t('workbench.group.batch.value'),
          control: controls.material,
          row: true,
          labelWidth: GROUP_BATCH_LABEL_WIDTH,
        }).element,
      )
      if (materialOptions.length === 0) {
        valueHost.append(kit.note('group-batch-empty-materials', t('workbench.group.batch.no-materials')))
      }
      return
    }
    if (field === 'surface') {
      controls.behavior = kit.select({
        className: 'group-batch-surface',
        options: GROUP_BATCH_SURFACE_BEHAVIORS.map((behavior) => ({
          value: behavior,
          label: t(`workbench.group.batch.behavior.${behavior}`),
        })),
        value: 'shell',
        width: GROUP_BATCH_VALUE_WIDTH,
      })
      valueHost.append(
        kit.field({
          label: t('workbench.group.batch.value'),
          control: controls.behavior,
          row: true,
          labelWidth: GROUP_BATCH_LABEL_WIDTH,
        }).element,
      )
      return
    }
    releases = releaseRows()
  }

  fieldSelect.native.addEventListener('change', () => {
    setStatus('')
    renderValue()
  })
  groupSelect.native.addEventListener('change', () => {
    setStatus('')
    refreshGroupHint()
  })
  renderValue()
  focusFirstControl(root)
  const cancel = kit.button({
    label: t('dialog.cancel'),
    className: 'group-batch-cancel',
    variant: 'secondary',
    onClick: () => {
      if (settled) return
      settled = true
      handle?.close?.()
      resolveDone(undefined)
    },
  })
  let submitting = false
  const confirm = kit.button({
    label: t('workbench.group.batch-confirm'),
    className: 'group-batch-confirm is-primary',
    variant: 'primary',
    onClick: () => {
      void submit()
    },
  })
  confirm.element.dataset.action = 'group-batch-assign-confirm'
  handle.footer.append(cancel.element, confirm.element, status)

  async function submit() {
    if (submitting || settled) return
    const field = fieldSelect.value
    const value = batchAssignValue(field, {
      sectionId: controls.section?.value,
      materialId: controls.material?.value,
      behavior: controls.behavior?.value,
      iDofs: releases === null ? [] : releases.get('i'),
      jDofs: releases === null ? [] : releases.get('j'),
    })
    if (
      (field === 'sectionId' || field === 'materialId') &&
      (!Number.isInteger(value) || value <= 0)
    ) {
      setStatus(
        field === 'sectionId'
          ? t('workbench.group.batch.no-sections')
          : t('workbench.group.batch.no-materials'),
      )
      return
    }
    submitting = true
    confirm.setDisabled(true)
    setStatus('')
    try {
      const result = await source.batchAssignGroup({
        groupId: Number(groupSelect.value),
        field,
        value,
      })
      if (result?.ok === true) {
        settled = true
        handle?.close?.()
        api.notify?.(batchAssignSummary(result), 'info')
        options.onSaved?.()
        resolveDone({ ok: true, updated: result.updated, skipped: result.skipped })
        return
      }
      const issues = Array.isArray(result?.issues) ? result.issues : []
      const message =
        (typeof result?.error?.message === 'string' && result.error.message !== ''
          ? result.error.message
          : undefined) ??
        (typeof issues[0]?.message === 'string' && issues[0].message !== ''
          ? issues[0].message
          : t('workbench.group.save-rejected'))
      setStatus(message)
    } catch (error) {
      setStatus(t('workbench.group.save-failed', { message: messageOf(error) }))
    } finally {
      submitting = false
      confirm.setDisabled(false)
    }
  }

  return done
}

/** 组内成员数（从构件侧数，与单一真相源一致；畸形文档按 0）。 */
function countMembers(document, groupId) {
  const members = Array.isArray(document?.members) ? document.members : []
  let count = 0
  for (const member of members) {
    if (member === null || typeof member !== 'object') continue
    if (Array.isArray(member.groupIds) && member.groupIds.includes(groupId)) count += 1
  }
  return count
}
