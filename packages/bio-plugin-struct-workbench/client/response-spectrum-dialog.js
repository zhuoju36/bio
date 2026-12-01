/**
 * **命名反应谱库对话框**：新建 / 编辑 / 删除可复用的反应谱定义。
 *
 * 布局与材料 / 截面 / 时程函数对话框同构：左列表 + 右表单 + footer
 * （应用 / 确定 / 取消），左侧下方是新建 / 复制 / 删除。
 *
 * | 字段 | 说明 |
 * |---|---|
 * | 名称 | 列表与报告里的可读标识，文档内唯一（工况引用走 id） |
 * | 单位 | `m/s²`（伪加速度谱）或 `m`（位移谱）；决定点列 `value` 的量纲 |
 * | 阻尼比 | 定义级默认值（0 ≤ ζ < 1）；新建工况时预填 `spec.damping` |
 * | 插值 | `linear`（缺省）/ `log-log`；log-log 要求周期与谱值全为正 |
 * | 点列 | 周期（s）- 谱值两列表格；周期严格升序、谱值非负、至少一点 |
 * | 备注 | 只做标注，不参与计算 |
 *
 * ## 为什么谱库与工况分开
 *
 * 同一条规范谱会被多条工况（多方向、多方案）引用。内联在工况里时改谱要逐条
 * 改，漏一条就得到两套不一致的结果且没有任何报错。定义库让"改一处、所有引用
 * 一起变"成为默认行为；工况只写 `spectrumId`，改名也不会让引用悬空。
 *
 * ## 校验分两层
 *
 * 本模块的 `responseSpectrumDraftErrors` 是**即时反馈**（空名 / 重名 / 点列
 * 升序 / 数值 / 阻尼）；服务端（`POST /api/struct/definitions/response-spectrum`）
 * 才是权威：它复用契约包的 `responseSpectrumDefinitionIssues`，与文档校验、
 * 派生层同一份实现。服务端错误原样显示在 footer，**不关闭窗口**。
 */

import { canOpenDialog } from './dialog-open.js'
import { t } from './i18n.js'

import { createDialogFrame, setSubmitEnabled } from './definitions-dialog.js'
import { createDialogKit, ensureDialogFormStyles, messageOf } from './load-editor-dialog.js'

/** 对话框稳定 id（平台据此保证单实例 + 记忆位置）。 */
export const RESPONSE_SPECTRUM_DIALOG_ID = 'struct-workbench.definitions.response-spectrum'

const DIALOG_SIZE = { size: 'xwide' }

/** 谱值单位（与契约包 `RESPONSE_SPECTRUM_UNITS` 同值；界面只做显示）。 */
export const SPECTRUM_UNIT_OPTIONS = [
  { value: 'm/s²', get label() { return t('workbench.response-spectrum.unit.acceleration') } },
  { value: 'm', get label() { return t('workbench.response-spectrum.unit.displacement') } },
]

/** 插值方式。 */
export const SPECTRUM_INTERPOLATION_OPTIONS = [
  { value: 'linear', get label() { return t('workbench.response-spectrum.interpolation.linear') } },
  { value: 'log-log', get label() { return t('workbench.response-spectrum.interpolation.log-log') } },
]

function textOf(value) {
  return typeof value === 'number' && Number.isFinite(value) ? String(value) : ''
}

function numberFromText(value) {
  if (typeof value === 'number') return Number.isFinite(value) ? value : undefined
  if (typeof value !== 'string' || value.trim() === '') return undefined
  const parsed = Number(value)
  return Number.isFinite(parsed) ? parsed : undefined
}

/** 一条空定义草稿（单位默认伪加速度、阻尼 0.05）。 */
export function blankResponseSpectrumDraft() {
  return {
    name: '',
    unit: 'm/s²',
    damping: '0.05',
    interpolation: 'linear',
    description: '',
    points: [{ period: '0', value: '' }],
  }
}

/** 文档里的命名反应谱 → 编辑草稿（数值存用户键入的字符串）。 */
export function responseSpectrumDraftOf(spectrum) {
  const draft = blankResponseSpectrumDraft()
  if (spectrum === null || typeof spectrum !== 'object') return draft
  const points = Array.isArray(spectrum.points) ? spectrum.points : []
  return {
    name: typeof spectrum.name === 'string' ? spectrum.name : '',
    unit: spectrum.unit === 'm' ? 'm' : 'm/s²',
    damping: textOf(spectrum.damping) === '' ? '0.05' : textOf(spectrum.damping),
    interpolation: spectrum.interpolation === 'log-log' ? 'log-log' : 'linear',
    description: typeof spectrum.description === 'string' ? spectrum.description : '',
    points:
      points.length === 0
        ? [{ period: '0', value: '' }]
        : points.map((point) => ({
            period: textOf(point?.period),
            value: textOf(point?.value),
          })),
  }
}

/** 复制草稿（「复制」按钮用）。 */
export function copyResponseSpectrumDraft(draft) {
  return {
    ...draft,
    name: draft.name.trim() === '' ? '' : `${draft.name} 副本`,
    points: draft.points.map((point) => ({ ...point })),
  }
}

/**
 * 草稿校验：返回 `{ field, message }[]`（空数组 = 可提交）。
 *
 * 字段路径与服务端请求体对齐（`responseSpectrum.points`），界面据此把错误标到
 * 对应控件上。面对畸形草稿不抛异常。
 */
export function responseSpectrumDraftErrors(draft, options = {}) {
  const errors = []
  const push = (field, message) => errors.push({ field, message })
  const name = typeof draft?.name === 'string' ? draft.name.trim() : ''
  if (name === '') push('responseSpectrum.name', t('workbench.response-spectrum.name-required'))
  const spectra = Array.isArray(options.spectra) ? options.spectra : []
  if (
    name !== '' &&
    spectra.some((entry) => entry?.id !== options.selfId && String(entry?.name ?? '').trim() === name)
  ) {
    push('responseSpectrum.name', t('workbench.response-spectrum.name-duplicate', { name }))
  }
  const unit = draft?.unit
  if (unit !== 'm/s²' && unit !== 'm') push('responseSpectrum.unit', t('workbench.response-spectrum.unit-invalid'))
  const damping = numberFromText(draft?.damping)
  if (damping === undefined || damping < 0 || damping >= 1) {
    push('responseSpectrum.damping', t('workbench.response-spectrum.damping-invalid'))
  }
  const logLog = draft?.interpolation === 'log-log'
  const points = Array.isArray(draft?.points) ? draft.points : []
  if (points.length === 0) push('responseSpectrum.points', t('workbench.response-spectrum.points-empty'))
  let previousPeriod
  let positivityReported = false
  for (const [index, point] of points.entries()) {
    const period = numberFromText(point?.period)
    const value = numberFromText(point?.value)
    if (period === undefined || period < 0) {
      push(`responseSpectrum.points.${index}.period`, t('workbench.response-spectrum.period-invalid', { index: index + 1 }))
    } else {
      if (previousPeriod !== undefined && !(period > previousPeriod)) {
        push(
          `responseSpectrum.points.${index}.period`,
          t('workbench.response-spectrum.period-order', { index: index + 1, previous: previousPeriod }),
        )
      }
      previousPeriod = period
      if (logLog && !(period > 0) && !positivityReported) {
        positivityReported = true
        push(`responseSpectrum.points.${index}.period`, t('workbench.response-spectrum.log-log-positive'))
      }
    }
    if (value === undefined || value < 0) {
      push(`responseSpectrum.points.${index}.value`, t('workbench.response-spectrum.value-invalid', { index: index + 1 }))
    } else if (logLog && !(value > 0) && !positivityReported) {
      positivityReported = true
      push(`responseSpectrum.points.${index}.value`, t('workbench.response-spectrum.log-log-positive'))
    }
  }
  return errors
}

/** 草稿 → 服务端请求体里的定义（数值化；非法输入交给校验先拦）。 */
export function responseSpectrumFromDraft(draft) {
  const damping = numberFromText(draft.damping)
  return {
    name: String(draft.name ?? '').trim(),
    unit: draft.unit === 'm' ? 'm' : 'm/s²',
    damping: damping === undefined ? 0.05 : damping,
    ...(draft.interpolation === 'log-log' ? { interpolation: 'log-log' } : {}),
    ...(String(draft.description ?? '').trim() === ''
      ? {}
      : { description: String(draft.description).trim() }),
    points: (Array.isArray(draft.points) ? draft.points : []).map((point) => ({
      period: numberFromText(point.period),
      value: numberFromText(point.value),
    })),
  }
}

/** 列表行摘要：`m/s² · 8 点 · 被 2 个工况引用`。 */
export function responseSpectrumSummary(spectrum, usageCount = 0) {
  const points = Array.isArray(spectrum?.points) ? spectrum.points.length : 0
  const unit = spectrum?.unit === 'm' ? 'm' : 'm/s²'
  const damp = numberFromText(spectrum?.damping)
  return (
    `${unit} · ${points} 点` +
    (damp === undefined ? '' : ` · ζ=${String(damp)}`) +
    (usageCount > 0 ? ` · 被 ${usageCount} 个工况引用` : '')
  )
}

/**
 * 打开命名反应谱库对话框。
 *
 * @param {object} api 客户端插件 facade（必须有 `openDialog`）
 * @param {{source?: object, spectrum?: object, confirm?: Function, onSaved?: Function}} [options]
 */
export function openResponseSpectrumDialog(api, options = {}) {
  if (!canOpenDialog(api)) {
    throw new Error('openResponseSpectrumDialog 需要对话框能力（api.openDialogShell / api.openDialog）：请在客户端插件 facade 上转发平台对话框能力。')
  }
  const source =
    options.source ?? (api.structWorkbench !== null && typeof api.structWorkbench === 'object'
      ? api.structWorkbench
      : undefined)
  if (
    source === undefined ||
    typeof source.definitions !== 'function' ||
    typeof source.saveResponseSpectrum !== 'function'
  ) {
    api.notify?.(t('workbench.response-spectrum.no-source'), 'error')
    return undefined
  }

  let snapshot = null
  let currentId = null
  let draft = blankResponseSpectrumDraft()
  let dirty = false
  let saving = false
  let closed = false

  const frame = createDialogFrame(api, {
    id: RESPONSE_SPECTRUM_DIALOG_ID,
    title: t('workbench.response-spectrum.dialog-title'),
    ...DIALOG_SIZE,
    listTitle: t('workbench.response-spectrum.list-title'),
    newLabel: t('workbench.response-spectrum.new'),
    confirm: options.confirm,
    isDirty: () => dirty && !closed,
    onClose: () => {
      closed = true
    },
    onNew: async () => {
      if (!(await confirmDiscard())) return
      currentId = null
      draft = blankResponseSpectrumDraft()
      dirty = false
      renderForm()
      renderList()
    },
    onCopy: async () => {
      if (!(await confirmDiscard())) return
      currentId = null
      draft = copyResponseSpectrumDraft(draft)
      dirty = true
      renderForm()
      renderList()
    },
    onDelete: () => {
      void removeCurrent()
    },
  })
  const doc = frame.doc
  const kit = createDialogKit(api, doc)
  ensureDialogFormStyles(api, doc)

  const nameInput = kit.text({
    className: 'rs-name',
    value: draft.name,
    placeholder: t('workbench.response-spectrum.name-placeholder'),
  })
  const unitSelect = kit.select({ className: 'rs-unit', options: SPECTRUM_UNIT_OPTIONS, value: draft.unit })
  const dampingInput = kit.number({ className: 'rs-damping', value: draft.damping })
  const interpolationSelect = kit.select({
    className: 'rs-interpolation',
    options: SPECTRUM_INTERPOLATION_OPTIONS,
    value: draft.interpolation,
  })
  const descriptionInput = kit.text({
    className: 'rs-description',
    value: draft.description,
    placeholder: t('workbench.response-spectrum.description-placeholder'),
  })

  const nameField = kit.field({ label: t('workbench.response-spectrum.name'), control: nameInput })
  const unitField = kit.field({ label: t('workbench.response-spectrum.unit'), row: true, control: unitSelect })
  const dampingField = kit.field({ label: t('workbench.response-spectrum.damping'), row: true, control: dampingInput })
  const interpolationField = kit.field({
    label: t('workbench.response-spectrum.interpolation'),
    row: true,
    control: interpolationSelect,
  })
  const descriptionField = kit.field({
    label: t('workbench.response-spectrum.description'),
    control: descriptionInput,
  })

  const pointsHost = kit.element('div', 'rs-points-host')
  const pointsTitle = kit.element('div', 'rs-points-title', t('workbench.response-spectrum.points-title'))
  const addPointButton = kit.button({
    label: t('workbench.response-spectrum.add-point'),
    className: 'rs-add-point',
    size: 'sm',
    variant: 'secondary',
    onClick: () => {
      const last = draft.points[draft.points.length - 1]
      const previous = last === undefined ? undefined : numberFromText(last.period)
      draft.points = [
        ...draft.points,
        { period: previous === undefined ? '' : String(previous + 0.1), value: '' },
      ]
      dirty = true
      renderForm()
      refresh()
    },
  })
  const usageText = kit.note('rs-usage', '', 'muted')
  const fieldsError = kit.note('rs-fields-error', '', 'error')
  fieldsError.hidden = true

  frame.formPane.append(
    nameField.element,
    unitField.element,
    dampingField.element,
    interpolationField.element,
    descriptionField.element,
    pointsTitle,
    pointsHost,
    addPointButton.element,
    fieldsError,
    usageText,
  )

  const fields = new Map([
    ['responseSpectrum.name', { control: nameInput, field: nameField }],
    ['responseSpectrum.unit', { control: unitSelect, field: unitField }],
    ['responseSpectrum.damping', { control: dampingInput, field: dampingField }],
    ['responseSpectrum.interpolation', { control: interpolationSelect, field: interpolationField }],
  ])

  async function confirmDiscard() {
    if (!dirty) return true
    if (frame.confirm === undefined) return true
    return (
      (await frame.confirm(t('workbench.response-spectrum.discard'), {
        title: t('workbench.response-spectrum.discard-title'),
        detail: t('workbench.response-spectrum.discard-detail'),
        confirmLabel: t('workbench.response-spectrum.discard-confirm'),
        tone: 'danger',
      })) === true
    )
  }

  for (const [fieldKey, entry] of fields) {
    entry.control.native.addEventListener('input', () => {
      if (fieldKey === 'responseSpectrum.name') draft.name = entry.control.value
      else if (fieldKey === 'responseSpectrum.unit') draft.unit = entry.control.value
      else if (fieldKey === 'responseSpectrum.damping') draft.damping = entry.control.value
      else draft.interpolation = entry.control.value
      dirty = true
      refresh()
    })
    entry.control.native.addEventListener('change', () => {
      if (fieldKey === 'responseSpectrum.unit') draft.unit = entry.control.value
      if (fieldKey === 'responseSpectrum.interpolation') {
        draft.interpolation = entry.control.value
        dirty = true
        renderForm()
      }
      refresh()
    })
  }
  descriptionInput.native.addEventListener('input', () => {
    draft.description = descriptionInput.value
    dirty = true
  })
  frame.cancelButton.addEventListener('click', () => frame.handle.close())
  frame.applyButton.addEventListener('click', () => {
    void save(false)
  })
  frame.confirmButton.addEventListener('click', () => {
    void save(true)
  })

  function currentValidation() {
    return {
      errors: responseSpectrumDraftErrors(draft, {
        ...(snapshot === null ? {} : { spectra: snapshot.responseSpectra }),
        ...(currentId === null ? {} : { selfId: currentId }),
      }),
    }
  }

  function updateUsage() {
    if (snapshot === null || currentId === null) {
      usageText.textContent = currentId === null ? t('workbench.response-spectrum.new-note') : ''
      return
    }
    const count = snapshot.usage?.responseSpectra?.[String(currentId)] ?? 0
    usageText.textContent = t('workbench.response-spectrum.usage', { count })
  }

  function refresh() {
    const validation = currentValidation()
    const firstByField = new Map()
    for (const error of validation.errors) {
      if (!firstByField.has(error.field)) firstByField.set(error.field, error.message)
    }
    for (const [fieldKey, entry] of fields) {
      const invalid = firstByField.has(fieldKey)
      entry.control.setInvalid(invalid)
      entry.field?.setError(invalid ? firstByField.get(fieldKey) : '')
    }
    // 点列错误没有独立控件句柄：把第一条挂到表格上方的说明里。
    const pointError = validation.errors.find((error) => error.field.startsWith('responseSpectrum.points'))
    fieldsError.textContent = pointError?.message ?? ''
    fieldsError.hidden = pointError === undefined
    setSubmitEnabled(frame, !saving && validation.errors.length === 0)
    frame.setApplyLabel(saving ? t('workbench.dialog.saving') : t('dialog.apply'))
    frame.setConfirmLabel(saving ? t('workbench.dialog.saving') : t('dialog.ok'))
    frame.copyButton.disabled = saving
    frame.deleteButton.disabled = saving || currentId === null
    frame.handle.setTitleSuffix(dirty ? frame.dirtyMark : null)
    updateUsage()
  }

  /** 重建点列表格（增删行时重建；单格编辑只改草稿，不重建以免丢焦点）。 */
  function renderPoints() {
    pointsHost.replaceChildren()
    for (const [index, point] of draft.points.entries()) {
      const row = kit.element('div', `rs-point-row rs-point-row-${index}`)
      const period = kit.number({ className: `rs-period rs-period-${index}`, value: point.period })
      period.native.addEventListener('input', () => {
        draft.points[index] = { ...draft.points[index], period: period.value }
        dirty = true
        refresh()
      })
      const value = kit.number({ className: `rs-value rs-value-${index}`, value: point.value })
      value.native.addEventListener('input', () => {
        draft.points[index] = { ...draft.points[index], value: value.value }
        dirty = true
        refresh()
      })
      const remove = kit.button({
        label: '×',
        className: `rs-point-remove rs-point-remove-${index}`,
        size: 'sm',
        variant: 'danger',
        title: t('workbench.response-spectrum.remove-point', { index: index + 1 }),
        onClick: () => {
          draft.points = draft.points.filter((_item, at) => at !== index)
          dirty = true
          renderForm()
          refresh()
        },
      })
      row.append(
        kit.element('span', 'rs-point-index', String(index + 1)),
        period.element,
        value.element,
        remove.element,
      )
      pointsHost.append(row)
    }
  }

  function renderForm() {
    nameInput.setValue(draft.name)
    unitSelect.setValue(draft.unit)
    dampingInput.setValue(draft.damping)
    interpolationSelect.setValue(draft.interpolation)
    descriptionInput.setValue(draft.description)
    renderPoints()
    refresh()
  }

  function renderList() {
    const spectra = snapshot === null ? [] : (snapshot.responseSpectra ?? [])
    frame.listNode.replaceChildren()
    if (spectra.length === 0) {
      frame.listNode.append(
        kit.note('bio-dialog-list-empty rs-list-empty', t('workbench.response-spectrum.empty')),
      )
      return
    }
    for (const spectrum of spectra) {
      const count = snapshot?.usage?.responseSpectra?.[String(spectrum?.id)] ?? 0
      const row = kit.button({
        label: `${String(spectrum?.name ?? '')} · ${responseSpectrumSummary(spectrum, count)}`,
        className: 'rs-list-item bio-dialog-list-item',
        variant: 'ghost',
        onClick: () => {
          if (spectrum?.id === currentId) return
          void (async () => {
            if (!(await confirmDiscard())) return
            selectSpectrum(spectrum?.id)
          })()
        },
      })
      row.element.value = String(spectrum?.id ?? '')
      if (spectrum?.id === currentId) row.element.className += ' is-active'
      frame.listNode.append(row.element)
    }
  }

  function selectSpectrum(id) {
    const spectra = snapshot === null ? [] : (snapshot.responseSpectra ?? [])
    const spectrum = spectra.find((item) => item?.id === id)
    if (spectrum === undefined) return
    currentId = spectrum.id
    draft = responseSpectrumDraftOf(spectrum)
    dirty = false
    renderForm()
    renderList()
  }

  async function reload(selectId) {
    const result = await source.definitions()
    if (closed) return
    if (!result?.ok) {
      frame.listNode.replaceChildren(
        kit.note(
          'rs-list-error',
          t('workbench.response-spectrum.load-failed', {
            message: result?.error?.message ?? '?',
          }),
          'error',
        ),
      )
      return
    }
    snapshot = result.definitions
    renderList()
    if (selectId !== undefined) {
      selectSpectrum(selectId)
      return
    }
    const spectra = snapshot.responseSpectra ?? []
    if (currentId !== null && spectra.some((item) => item?.id === currentId)) {
      selectSpectrum(currentId)
    } else if (spectra.length > 0) {
      selectSpectrum(spectra[0].id)
    } else {
      currentId = null
      draft = blankResponseSpectrumDraft()
      dirty = false
      renderForm()
    }
  }

  async function save(closeAfter) {
    if (saving) return false
    const validation = currentValidation()
    if (validation.errors.length > 0) {
      refresh()
      return false
    }
    const definition = responseSpectrumFromDraft(draft)
    saving = true
    frame.footerError.textContent = ''
    refresh()
    const payload = {
      action: currentId === null ? 'create' : 'update',
      ...(currentId === null ? {} : { id: currentId }),
      responseSpectrum: definition,
    }
    let result
    try {
      result = await source.saveResponseSpectrum(payload)
    } catch (error) {
      result = { ok: false, error: { code: 'save-failed', message: messageOf(error) } }
    }
    saving = false
    if (!result?.ok) {
      frame.footerError.textContent = result?.error?.message ?? t('workbench.response-spectrum.save-failed')
      refresh()
      return false
    }
    currentId = result.id
    dirty = false
    await reload(result.id)
    frame.footerError.textContent = ''
    api.setStatus?.(t('workbench.response-spectrum.saved', { name: definition.name, id: result.id }))
    options.onSaved?.()
    if (closeAfter) frame.handle.close()
    return true
  }

  async function removeCurrent() {
    if (currentId === null || saving) return
    const name = draft.name || `#${currentId}`
    if (
      frame.confirm !== undefined &&
      (await frame.confirm(t('workbench.response-spectrum.delete-confirm', { name }), {
        title: t('workbench.response-spectrum.delete-title'),
        detail: t('workbench.response-spectrum.delete-detail'),
        confirmLabel: t('workbench.response-spectrum.delete-confirm-label'),
        tone: 'danger',
      })) !== true
    ) {
      return
    }
    saving = true
    frame.footerError.textContent = ''
    refresh()
    let result
    try {
      result = await source.saveResponseSpectrum({ action: 'delete', id: currentId })
    } catch (error) {
      result = { ok: false, error: { code: 'delete-failed', message: messageOf(error) } }
    }
    saving = false
    if (!result?.ok) {
      // 被工况引用时服务端点名工况：原样显示，窗口保持打开让用户去改引用。
      frame.footerError.textContent = result?.error?.message ?? t('workbench.response-spectrum.delete-failed')
      refresh()
      return
    }
    dirty = false
    currentId = null
    draft = blankResponseSpectrumDraft()
    await reload(undefined)
    frame.footerError.textContent = ''
    api.setStatus?.(t('workbench.response-spectrum.deleted', { name }))
  }

  void reload(options.spectrum?.id)
  return frame.handle
}
