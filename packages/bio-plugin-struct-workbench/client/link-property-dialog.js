/**
 * **Link 属性库对话框**（v10 / ADR-0100）：新建 / 修改 / 删除命名
 * `document.linkProperties`。
 *
 * 布局与材料 / 截面 / 反应谱对话框同构：左列表 + 右表单 + footer（应用 / 确定 /
 * 取消），列表头有新建 / 复制 / 删除。表单按属性类型显示关键参数：
 *
 *  - `linear` / `coupled-linear`（含 6×6 耦合矩阵）；
 *  - `gap` / `hook` / `damper` / `plastic-wen` 至少可编辑类型必填字段；
 *  - 其余非线性 / 隔震类型显示契约里的方向参数；
 *  - 方向字段按 6 个局部自由度（U1..R3）逐项编辑，可勾选启用哪些方向。
 *
 * 服务端接口约定（宿主需桥接）：`POST /api/struct/definitions/link-property`
 * `{ action:'create'|'update'|'delete', id?, linkProperty? }`，经
 * `source.saveLinkProperty(payload)` 调用。宿主尚未提供时命令禁用 / 对话框
 * 显式报错，不把未保存当成成功。
 */

import { canOpenDialog } from './dialog-open.js'
import { t } from './i18n.js'
import { createDialogFrame, paintFieldErrors, setSubmitEnabled } from './definitions-dialog.js'
import { createDialogKit, ensureDialogFormStyles, messageOf } from './load-editor-dialog.js'
import {
  DIRECTION_FIELD_META,
  LINK_DOFS,
  LINK_PROPERTY_TYPES,
  copyLinkPropertyDraft,
  directionFieldKeysOfType,
  linkDofDampingUnit,
  linkDofStiffnessUnit,
  linkPropertyDraftOf,
  linkPropertyPayload,
  linkPropertyTypeLabel,
  newLinkPropertyDraft,
  validateLinkPropertyDraft,
} from './link-property-model.js'

/** 对话框稳定 id（平台据此保证单实例 + 记忆位置）。 */
export const LINK_PROPERTY_DIALOG_ID = 'struct-workbench.definitions.link-property'

const DIALOG_SIZE = { size: 'xwide', height: 760 }

/** 宿主提供 Link 属性读写能力？（命令禁用条件） */
export function canEditLinkProperty(source) {
  return (
    source !== undefined &&
    source !== null &&
    typeof source.definitions === 'function' &&
    typeof source.saveLinkProperty === 'function'
  )
}

/**
 * 打开 Link 属性库对话框。
 *
 * @param {object} api 客户端插件 facade
 * @param {{source?: object, store?: object, propertyId?: string, confirm?: Function, onSaved?: Function}} [options]
 */
export function openLinkPropertyDialog(api, options = {}) {
  if (!canOpenDialog(api)) {
    throw new Error('openLinkPropertyDialog 需要对话框能力（api.openDialogShell / api.openDialog）。')
  }
  const source =
    options.source ??
    (api.structWorkbench !== null && typeof api.structWorkbench === 'object'
      ? api.structWorkbench
      : undefined)
  if (!canEditLinkProperty(source)) {
    api.notify?.(t('workbench.link-property.no-source'), 'error')
    return undefined
  }

  let properties = []
  let currentId = null
  let draft = newLinkPropertyDraft()
  let dirty = false
  let saving = false
  let closed = false
  let controls = new Map()
  let fieldsError
  let formHost
  /** 方向卡片默认只展开第一个启用方向，避免 6 张卡片把表单拉到数千像素。 */
  let openDirections = new Set(['U1'])
  let advancedOpen = false

  const frame = createDialogFrame(api, {
    id: LINK_PROPERTY_DIALOG_ID,
    title: t('workbench.link-property.dialog-title'),
    ...DIALOG_SIZE,
    listTitle: t('workbench.link-property.list-title'),
    newLabel: t('workbench.link-property.new'),
    store: options.store,
    onLockChange: () => refresh(),
    confirm: options.confirm,
    isDirty: () => dirty && !closed,
    onClose: () => {
      closed = true
    },
    onNew: async () => {
      if (!(await confirmDiscard())) return
      const existingNames = properties.map((property) => property?.name)
      currentId = null
      draft = newLinkPropertyDraft({ existingNames })
      dirty = false
      openDirections = new Set(['U1'])
      advancedOpen = false
      renderForm()
      renderList()
    },
    onCopy: async () => {
      if (!(await confirmDiscard())) return
      currentId = null
      draft = copyLinkPropertyDraft(draft)
      dirty = true
      openDirections = new Set([firstEnabledDirection()])
      advancedOpen = hasAdvancedValues()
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

  formHost = kit.element('div', 'lp-form')
  fieldsError = kit.note('lp-fields-error', '', 'error')
  fieldsError.hidden = true
  // 校验摘要放在表单顶部：长表单（6 个方向卡片）下，放在底部的错误
  // 会藏在滚动区外，用户只看到红框却不知道原因。
  frame.formPane.append(fieldsError, formHost)

  async function confirmDiscard() {
    if (!dirty) return true
    if (frame.confirm === undefined) return true
    return (await frame.confirm(t('workbench.link-property.discard-confirm'), {
      title: t('workbench.link-property.discard-title'),
      detail: t('workbench.link-property.discard-detail'),
      confirmLabel: t('workbench.link-property.discard-confirm-label'),
    })) === true
  }

  function currentValidation() {
    return validateLinkPropertyDraft(draft, {
      properties,
      selfId: currentId === null ? undefined : currentId,
    })
  }

  function firstEnabledDirection() {
    return LINK_DOFS.find((dof) => draft.directions?.[dof]?.enabled !== false) ?? 'U1'
  }

  function hasAdvancedValues() {
    return (
      ['mass', 'weight', 'defLength', 'defArea', 'frequencyDependent'].some(
        (key) => String(draft[key] ?? '').trim() !== '',
      ) ||
      ['rotInertia', 'pDelta'].some(
        (key) =>
          Array.isArray(draft[key]) &&
          draft[key].some((value) => String(value ?? '').trim() !== ''),
      )
    )
  }

  function field(label, control, path, options = {}) {
    controls.set(path, control)
    return kit.field({
      label,
      control,
      row: options.row === true,
      labelWidth: 150,
      unit: options.unit,
      help: options.help,
    }).element
  }

  function numberField(label, path, value, options = {}) {
    const input = kit.number({
      className: options.className,
      value: value ?? '',
      placeholder: options.placeholder,
      onInput: (next) => {
        options.set?.(next)
        dirty = true
        refresh()
      },
    })
    return field(label, input, path, options)
  }

  function booleanField(label, path, value, options = {}) {
    const input = kit.checkbox({
      className: options.className,
      label,
      checked: value === true,
      onChange: (next) => {
        options.set?.(next)
        dirty = true
        refresh()
      },
    })
    controls.set(path, input)
    return input.element
  }

  function directionField(dof, direction, key, path) {
    const meta = DIRECTION_FIELD_META[key]
    const label = `${meta.label()}${meta.unit ? `（${meta.unit(dof)}）` : ''}`
    if (meta.kind === 'boolean') {
      return booleanField(label, path, direction[key], {
        set: (next) => {
          direction[key] = next
        },
      })
    }
    if (meta.kind === 'select') {
      const select = kit.select({
        className: `lp-direction-${dof}-${key}`,
        options: [
          { value: '', label: t('workbench.link-property.select-placeholder') },
          ...meta.options.map((option) => ({
            value: option,
            label: meta.optionLabel?.(option) ?? option,
          })),
        ],
        value: direction[key] ?? '',
        onChange: (next) => {
          direction[key] = next
          dirty = true
          refresh()
        },
      })
      return field(label, select, path, { row: true })
    }
    if (meta.kind === 'curve') {
      const textarea = kit.textarea({
        className: `lp-direction-${dof}-${key}`,
        value: direction[key] ?? '',
        rows: 3,
        placeholder: '0, 0\n0.01, 1000',
      })
      controls.set(path, textarea)
      textarea.native.addEventListener('input', () => {
        direction[key] = textarea.value
        dirty = true
        refresh()
      })
      return field(label, textarea, path, {
        help: t('workbench.auto.16a029b2eb'),
      })
    }
    return numberField(label, path, direction[key] ?? '', {
      className: `lp-direction-${dof}-${key}`,
      set: (next) => {
        direction[key] = next
      },
    })
  }

  function renderForm() {
    formHost.replaceChildren()
    controls = new Map()
    if (fieldsError !== undefined) {
      fieldsError.textContent = ''
      fieldsError.hidden = true
    }

    const nameInput = kit.text({ className: 'lp-name', value: draft.name, placeholder: t('workbench.link-property.name-placeholder') })
    nameInput.native.addEventListener('input', () => {
      draft.name = nameInput.value
      dirty = true
      refresh()
    })
    controls.set('linkProperty.name', nameInput)
    const typeSelect = kit.select({
      className: 'lp-type',
      options: LINK_PROPERTY_TYPES.map((type) => ({
        value: type,
        label: linkPropertyTypeLabel(type),
      })),
      value: draft.type,
      onChange: (next) => {
        // 从 coupled-linear 切走时清掉不可见的耦合矩阵，避免"看不到却一直写盘"。
        if (draft.type === 'coupled-linear' && next !== 'coupled-linear') {
          draft.coupledStiffness = ''
          draft.coupledDamping = ''
        }
        draft.type = next
        dirty = true
        renderForm()
      },
    })
    controls.set('linkProperty.type', typeSelect)

    formHost.append(
      kit.field({ label: t('workbench.link-property.name'), control: nameInput, row: true, labelWidth: 150 }).element,
      kit.field({ label: t('workbench.link-property.type'), control: typeSelect, row: true, labelWidth: 150 }).element,
    )

    // ── coupled-linear：6×6 矩阵（文本 36 个数） ─────────────
    if (draft.type === 'coupled-linear' || draft.coupledStiffness !== '' || draft.coupledDamping !== '') {
      for (const [key, label, className] of [
        ['coupledStiffness', t('workbench.link.property.coupled-stiffness'), 'lp-coupledStiffness'],
        ['coupledDamping', t('workbench.link.property.coupled-damping'), 'lp-coupledDamping'],
      ]) {
        const textarea = kit.textarea({
          className,
          value: draft[key],
          rows: 6,
          placeholder: 'k11 k12 ... k16\n...',
        })
        controls.set(`linkProperty.${key}`, textarea)
        textarea.native.addEventListener('input', () => {
          draft[key] = textarea.value
          dirty = true
          refresh()
        })
        formHost.append(
          kit.field({
            label,
            control: textarea,
            help: t('workbench.link-property.matrix-help'),
          }).element,
        )
      }
    }

    // ── 方向属性：6 个局部自由度 ───────────────────────────
    const directionsTitle = kit.element('div', 'lp-directions-title', t('workbench.link-property.directions-title'))
    formHost.append(directionsTitle)
    for (const dof of LINK_DOFS) {
      const direction = draft.directions[dof]
      if (direction === undefined) continue
      const enabled = kit.checkbox({
        className: `lp-direction-${dof}-enabled`,
        label: `${t('workbench.link-property.direction-enabled')} ${dof}`,
        checked: direction.enabled !== false,
        onChange: (next) => {
          direction.enabled = next
          if (next) openDirections.add(dof)
          else openDirections.delete(dof)
          dirty = true
          renderForm()
        },
      })
      controls.set(`linkProperty.directions.${dof}.enabled`, enabled)
      if (direction.enabled === false) {
        formHost.append(enabled.element)
        continue
      }
      const details = kit.element('details', 'lp-direction-card')
      if (openDirections.has(dof)) details.setAttribute('open', '')
      details.addEventListener('toggle', () => {
        if (details.open === true) openDirections.add(dof)
        else openDirections.delete(dof)
      })
      details.append(
        kit.element(
          'summary',
          'lp-direction-summary',
          direction.fixed === true
            ? `${dof} · ${t('workbench.link.property.fixed')}`
            : `${dof}`,
        ),
      )
      const cardBody = kit.element('div', 'lp-direction-body')
      cardBody.append(enabled.element)
      cardBody.append(
        field(`${t('workbench.link-property.effective-stiffness')}（${linkDofStiffnessUnit(dof)}）`, kit.number({
          className: `lp-direction-${dof}-effectiveStiffness`,
          value: direction.effectiveStiffness,
          onInput: (next) => {
            direction.effectiveStiffness = next
            dirty = true
            refresh()
          },
        }), `linkProperty.directions.${dof}.effectiveStiffness`, { row: true }),
        field(`${t('workbench.link-property.effective-damping')}（${linkDofDampingUnit(dof)}）`, kit.number({
          className: `lp-direction-${dof}-effectiveDamping`,
          value: direction.effectiveDamping,
          onInput: (next) => {
            direction.effectiveDamping = next
            dirty = true
            refresh()
          },
        }), `linkProperty.directions.${dof}.effectiveDamping`, { row: true }),
        booleanField(`${t('workbench.link.property.fixed')}（Fixed）`, `linkProperty.directions.${dof}.fixed`, direction.fixed, {
          className: `lp-direction-${dof}-fixed`,
          set: (next) => {
            direction.fixed = next
          },
        }),
        booleanField(`${t('workbench.link.property.nonlinear')}（Nonlinear）`, `linkProperty.directions.${dof}.nonlinear`, direction.nonlinear, {
          className: `lp-direction-${dof}-nonlinear`,
          set: (next) => {
            direction.nonlinear = next
          },
        }),
      )
      for (const key of directionFieldKeysOfType(draft.type)) {
        cardBody.append(
          directionField(dof, direction, key, `linkProperty.directions.${dof}.${key}`),
        )
      }
      details.append(cardBody)
      formHost.append(details)
    }

    // ── 高级参数：非首屏刚需，默认折叠 ──────────────────────
    const advanced = kit.element('details', 'lp-advanced')
    if (advancedOpen) advanced.setAttribute('open', '')
    advanced.addEventListener('toggle', () => {
      advancedOpen = advanced.open === true
    })
    advanced.append(
      kit.element('summary', 'lp-advanced-summary', t('workbench.link-property.advanced')),
    )
    const advancedBody = kit.element('div', 'lp-advanced-body')
    advancedBody.append(
      numberField(t('workbench.link.property.mass'), 'linkProperty.mass', draft.mass, {
        className: 'lp-mass',
        set: (next) => {
          draft.mass = next
        },
        unit: 'kg',
      }),
      numberField(t('workbench.link.property.weight'), 'linkProperty.weight', draft.weight, {
        className: 'lp-weight',
        set: (next) => {
          draft.weight = next
        },
        unit: 'N',
      }),
      numberField(t('workbench.link.property.def-length'), 'linkProperty.defLength', draft.defLength, {
        className: 'lp-defLength',
        set: (next) => {
          draft.defLength = next
        },
        unit: 'm',
      }),
      numberField(t('workbench.link.property.def-area'), 'linkProperty.defArea', draft.defArea, {
        className: 'lp-defArea',
        set: (next) => {
          draft.defArea = next
        },
        unit: 'm²',
      }),
    )

    for (const [key, label, count, unit] of [
      ['rotInertia', t('workbench.link.property.rot-inertia'), 3, 'kg·m²'],
      ['pDelta', t('workbench.link.property.p-delta'), 4, ''],
    ]) {
      const row = kit.element('div', `lp-${key}-row`)
      for (let index = 0; index < count; index += 1) {
        const input = kit.number({
          className: `lp-${key}-${index}`,
          value: draft[key][index] ?? '',
        })
        input.native.addEventListener('input', () => {
          draft[key][index] = input.value
          dirty = true
          refresh()
        })
        row.append(input.element)
        if (index === 0) controls.set(`linkProperty.${key}`, input)
      }
      advancedBody.append(
        kit.field({
          label: `${label}${unit === '' ? '' : `（${unit}）`}`,
          control: { element: row },
          row: true,
          labelWidth: 150,
        }).element,
      )
    }

    // 频变属性（JSON 原样保留，steady-state 后续使用）
    const frequency = kit.textarea({
      className: 'lp-frequencyDependent',
      value: draft.frequencyDependent,
      rows: 3,
      placeholder: '{"frequencies":[...],"stiffness":[...],"damping":[...]}',
    })
    controls.set('linkProperty.frequencyDependent', frequency)
    frequency.native.addEventListener('input', () => {
      draft.frequencyDependent = frequency.value
      dirty = true
      refresh()
    })
    advancedBody.append(
      kit.field({
        label: t('workbench.link.property.frequency-dependent'),
        control: frequency,
        help: t('workbench.link-property.frequency-help'),
      }).element,
    )
    advanced.append(advancedBody)
    formHost.append(advanced)

    refresh()
  }

  function renderList() {
    frame.setListCount(properties.length)
    frame.listNode.replaceChildren()
    if (properties.length === 0) {
      frame.listNode.append(kit.note('bio-dialog-list-empty lp-list-empty', t('workbench.link-property.empty')))
      return
    }
    for (const property of properties) {
      const row = kit.button({
        label: `${String(property?.name ?? '')} · ${linkPropertyTypeLabel(property?.type)}`,
        className: 'lp-list-item bio-dialog-list-item',
        variant: 'ghost',
        onClick: () => {
          if (property?.id === currentId) return
          void (async () => {
            if (!(await confirmDiscard())) return
            selectProperty(property?.id)
          })()
        },
      })
      row.element.value = String(property?.id ?? '')
      if (property?.id === currentId) row.element.className += ' is-active'
      frame.listNode.append(row.element)
    }
  }

  function selectProperty(id) {
    const property = properties.find((item) => item?.id === id)
    if (property === undefined) return
    currentId = property.id
    draft = linkPropertyDraftOf(property)
    dirty = false
    openDirections = new Set([firstEnabledDirection()])
    advancedOpen = hasAdvancedValues()
    renderForm()
    renderList()
  }

  async function reload(selectId) {
    const result = await source.definitions()
    if (closed) return
    if (result !== null && typeof result === 'object' && result.ok === false) {
      frame.listNode.replaceChildren(
        kit.note(
          'lp-list-error',
          t('workbench.link-property.load-failed', {
            message: result?.error?.message ?? '?',
          }),
          'error',
        ),
      )
      return
    }
    const snapshot = result?.definitions ?? result
    let list = Array.isArray(snapshot?.linkProperties) ? snapshot.linkProperties : undefined
    if (list === undefined && typeof source.document === 'function') {
      const document = source.document()
      list = Array.isArray(document?.linkProperties) ? document.linkProperties : undefined
    }
    properties = Array.isArray(list) ? list : []
    renderList()
    if (selectId !== undefined && properties.some((item) => item?.id === selectId)) {
      selectProperty(selectId)
      return
    }
    if (currentId !== null && properties.some((item) => item?.id === currentId)) {
      selectProperty(currentId)
    } else if (properties.length > 0) {
      selectProperty(properties[0].id)
    } else {
      currentId = null
      draft = newLinkPropertyDraft()
      dirty = false
      openDirections = new Set(['U1'])
      advancedOpen = false
      renderForm()
    }
  }

  function refresh() {
    const validation = currentValidation()
    // 新建表单首次打开不先抛错误；用户开始编辑或提交后才展示校验摘要。
    const visibleErrors = dirty ? validation.errors : []
    paintFieldErrors(controls, visibleErrors)
    if (visibleErrors.length > 0) {
      fieldsError.textContent = visibleErrors.map((error) => `• ${error.message}`).join('\n')
      fieldsError.hidden = false
    } else {
      fieldsError.textContent = ''
      fieldsError.hidden = true
    }
    setSubmitEnabled(frame, !saving && validation.errors.length === 0)
    frame.setApplyLabel(saving ? t('workbench.dialog.saving') : t('dialog.apply'))
    frame.setConfirmLabel(saving ? t('workbench.dialog.saving') : t('dialog.ok'))
    frame.newButton.disabled = saving
    frame.copyButton.disabled = saving
    frame.deleteButton.disabled = saving || frame.locked || currentId === null
    frame.handle.setTitleSuffix(dirty ? frame.dirtyMark : null)
  }

  async function save(closeAfter) {
    if (saving) return false
    const validation = currentValidation()
    if (validation.errors.length > 0) {
      refresh()
      return false
    }
    saving = true
    frame.footerError.textContent = ''
    refresh()
    const payload =
      currentId === null
        ? linkPropertyPayload(draft, validation.values, { action: 'create' })
        : linkPropertyPayload(draft, validation.values, { action: 'update', id: currentId })
    let result
    try {
      result = await source.saveLinkProperty(payload)
    } catch (error) {
      result = { ok: false, error: { code: 'save-failed', message: messageOf(error) } }
    }
    saving = false
    if (!result?.ok) {
      frame.footerError.textContent =
        result?.error?.message ?? t('workbench.link-property.save-failed')
      refresh()
      return false
    }
    currentId = result.id ?? currentId
    dirty = false
    await reload(result.id ?? currentId ?? undefined)
    frame.footerError.textContent = ''
    api.setStatus?.(
      t('workbench.link-property.saved', {
        name: validation.values.name,
        id: result.id ?? currentId ?? '?',
      }),
    )
    options.onSaved?.()
    if (closeAfter) frame.handle.close()
    return true
  }

  async function removeCurrent() {
    if (currentId === null || saving) return
    const name = draft.name || `#${currentId}`
    if (
      frame.confirm !== undefined &&
      (await frame.confirm(t('workbench.link-property.delete-confirm', { name }), {
        title: t('workbench.link-property.delete-title'),
        detail: t('workbench.link-property.delete-detail'),
        confirmLabel: t('workbench.link-property.delete-confirm-label'),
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
      result = await source.saveLinkProperty({ action: 'delete', id: currentId })
    } catch (error) {
      result = { ok: false, error: { code: 'delete-failed', message: messageOf(error) } }
    }
    saving = false
    if (!result?.ok) {
      frame.footerError.textContent =
        result?.error?.message ?? t('workbench.link-property.delete-failed')
      refresh()
      return
    }
    dirty = false
    currentId = null
    draft = newLinkPropertyDraft()
    await reload(undefined)
    frame.footerError.textContent = ''
    api.setStatus?.(t('workbench.link-property.deleted', { name }))
  }

  frame.cancelButton.addEventListener('click', () => frame.handle.close())
  frame.applyButton.addEventListener('click', () => {
    void save(false)
  })
  frame.confirmButton.addEventListener('click', () => {
    void save(true)
  })

  renderForm()
  void reload(options.propertyId)
  return frame.handle
}
