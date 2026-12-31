/**
 * **复制对话框**（P7.10）：给选中构件 / 连接生成新 id 的副本（可选偏移 / 复制到点）。
 *
 * ## 为什么偏移与"复制到点"是两种写法
 *
 * 工程上两种意图都常见："往 +X 挪 1 m 再复制一份"与"在 (x,y,z) 再放一份"。
 * 前者用 `delta`（米，全局坐标），后者用"目标点 − 选择包围盒中心"换算成 delta；
 * 两者最终都发送同一个 `transform.delta`，服务端只有一种语义。
 *
 * ## 影响预览必须问服务端
 *
 * "将新建 N 构件、M 支座、K 荷载条目"里的支座 / 荷载 / 连接数量取决于副本几何
 * 与文档里既有对象的引用关系（哪些支座锚在被复制的构件端、哪些荷载引用它、
 * 哪些连接两端都在副本几何内）。客户端再算一遍必然与执行漂移，所以预览走
 * `POST /api/struct/clone` 的 `dryRun: true`（不写文档、不占撤销步）。
 *
 * ## 失败不关窗
 *
 * 锁定 422 / 参数非法 / 复制后新出现文档 error 都在窗口内显示服务端原文，
 * 用户改一下参数就能重试；取消（含 Esc）不写任何东西。
 */

import { canOpenDialog, openWorkbenchDialog } from './dialog-open.js'
import { t } from './i18n.js'
import { createDialogKit } from './load-editor-dialog.js'
import { bindLockedButton } from './lock-rules.js'
import {
  LENGTH_UNITS,
  convertUnitValue,
  selectionAnchor,
  selectionPoints,
  selectionTargets,
  unitScale,
} from './transform-dialog.js'

/** 对话框稳定 id（平台据此保证单实例 + 记忆位置）。 */
export const CLONE_DIALOG_ID = 'struct-workbench.model.clone'

/** 读一个有限数；空串 / NaN / Infinity 返回 `undefined`（不猜 0）。 */
function numeric(value) {
  if (typeof value === 'number') return Number.isFinite(value) ? value : undefined
  if (typeof value !== 'string' || value.trim() === '') return undefined
  const parsed = Number(value)
  return Number.isFinite(parsed) ? parsed : undefined
}

/** 3 个有限数才算坐标；否则 `undefined`（不猜一个点）。 */
function readPoint(value) {
  if (!Array.isArray(value) || value.length !== 3) return undefined
  const [x, y, z] = value
  if (![x, y, z].every((component) => typeof component === 'number' && Number.isFinite(component))) {
    return undefined
  }
  return [Number(x), Number(y), Number(z)]
}

/**
 * 对话框状态 → `POST /api/struct/clone` 请求体（纯函数，便于单测）。
 *
 * - 长度输入按 `draft.unit` 换算成**米**（文档层 SI）；
 * - "复制到点"用 `draft.anchor`（选中对象包围盒中心，米）作参考点：
 *   位移 = 目标点 − 参考点；
 * - `options` 三个开关**总是显式发送**：缺省值由 store 定义，界面把用户看到的
 *   勾选状态原样表达，避免"界面显示关、实际用了服务端缺省开"。
 *
 * @returns {{ ok: boolean, payload?: object, errors: { field: string, message: string }[] }}
 */
export function buildClonePayload(draft = {}) {
  const errors = []
  const need = (value, field, label) => {
    const parsed = numeric(value)
    if (parsed === undefined) {
      errors.push({ field, message: t('workbench.clone.invalid-number', { field: label }) })
    }
    return parsed
  }
  const scale = unitScale(draft.unit)
  const targets = draft.targets !== null && typeof draft.targets === 'object' ? draft.targets : {}

  let delta
  if (draft.moveTo === true) {
    const anchor = readPoint(draft.anchor)
    const tx = need(draft.to?.[0], 'to.x', t('workbench.clone.to.x'))
    const ty = need(draft.to?.[1], 'to.y', t('workbench.clone.to.y'))
    const tz = need(draft.to?.[2], 'to.z', t('workbench.clone.to.z'))
    if (anchor === undefined) {
      errors.push({ field: 'anchor', message: t('workbench.clone.no-anchor') })
    }
    if (errors.length > 0) return { ok: false, errors }
    delta = [tx * scale - anchor[0], ty * scale - anchor[1], tz * scale - anchor[2]]
  } else {
    const dx = need(draft.delta?.[0], 'delta.x', t('workbench.clone.dx'))
    const dy = need(draft.delta?.[1], 'delta.y', t('workbench.clone.dy'))
    const dz = need(draft.delta?.[2], 'delta.z', t('workbench.clone.dz'))
    if (errors.length > 0) return { ok: false, errors }
    delta = [dx * scale, dy * scale, dz * scale]
  }

  return {
    ok: true,
    payload: {
      targets,
      transform: { kind: 'translate', delta },
      options: {
        copySupports: draft.copySupports !== false,
        copyLoads: draft.copyLoads !== false,
        addToGroups: draft.addToGroups === true,
      },
    },
    errors,
  }
}

/** 数字的显示形式（去掉浮点尾巴，避免 0.30000000000000004）。 */
function pretty(value) {
  return Number.isFinite(value) ? String(Number(value.toPrecision(12))) : '0'
}

/**
 * 服务端预览 → 一句影响预览（`将新建 1 构件、1 支座、3 荷载条目`）。
 *
 * 计数口径来自 `result.counts`（`CloneCounts`），不在这里重算。
 */
export function describeClonePreview(result) {
  if (result === null || typeof result !== 'object') return ''
  const counts = result.counts !== null && typeof result.counts === 'object' ? result.counts : {}
  const number = (value) => (Number.isFinite(value) ? Number(value) : 0)
  const parts = [
    t('workbench.clone.preview.base', {
      members: number(counts.members),
      supports: number(counts.supports),
      loads: number(counts.loads),
    }),
  ]
  if (number(counts.links) > 0) {
    parts.push(t('workbench.clone.preview.links', { count: number(counts.links) }))
  }
  if (number(counts.groups) > 0) {
    parts.push(t('workbench.clone.preview.groups', { count: number(counts.groups) }))
  }
  if (number(counts.skipped) > 0) {
    parts.push(t('workbench.clone.preview.skipped', { count: number(counts.skipped) }))
  }
  const separator = t('workbench.clone.preview.separator')
  return parts.join(separator)
}

/**
 * 打开复制对话框。
 *
 * @param {object} api 客户端插件 facade（`openDialog` 必需）
 * @param {{ source?: object, store?: object, onApplied?: (result: object) => void }} [options]
 * @returns {{ close: () => void } | undefined}
 */
export function openCloneDialog(api, options = {}) {
  if (!canOpenDialog(api)) {
    api?.notify?.(t('workbench.clone.dialog-unavailable'), 'error')
    return undefined
  }
  const source = options.source
  if (source === undefined || typeof source.clone !== 'function') {
    api.notify?.(t('workbench.clone.unavailable'), 'error')
    return undefined
  }
  const store = options.store
  let document
  try {
    document = typeof source.document === 'function' ? source.document() : {}
  } catch (error) {
    api.notify?.(
      t('workbench.clone.document-failed', {
        message: error instanceof Error ? error.message : String(error),
      }),
      'error',
    )
    return undefined
  }
  const selection = store?.state?.selection
  const selectionSet = store?.state?.selectionSet
  const chosen = selectionTargets(document, selection, selectionSet)
  // 复制只支持构件 / 连接；只选中节点时没有可复制的对象（节点不是文档实体）。
  if (chosen.memberCount === 0 && chosen.linkCount === 0) {
    api.notify?.(t('workbench.clone.empty-selection'), 'info')
    return undefined
  }
  const anchor = selectionAnchor(selectionPoints(document, chosen.targets))
  const targets = {
    ...(chosen.memberCount === 0 ? {} : { memberIds: chosen.targets.memberIds }),
    ...(chosen.linkCount === 0 ? {} : { linkIds: chosen.targets.linkIds }),
  }

  const draft = {
    targets,
    unit: 'm',
    moveTo: false,
    anchor,
    copySupports: true,
    copyLoads: true,
    addToGroups: false,
  }

  let handle
  let settled = false
  let applying = false
  let stopApplyLock = () => {}
  let previewTimer = null
  try {
    handle = openWorkbenchDialog(api, {
      id: CLONE_DIALOG_ID,
      title: t('workbench.clone.title'),
      description: t('workbench.clone.dialog-hint'),
      size: 'standard',
      height: 460,
      onClose: () => {
        stopApplyLock()
        settled = true
        if (previewTimer !== null) {
          clearTimeout(previewTimer)
          previewTimer = null
        }
      },
    })
  } catch (error) {
    api.notify?.(
      t('workbench.clone.dialog-failed', {
        message: error instanceof Error ? error.message : String(error),
      }),
      'error',
    )
    return undefined
  }

  const doc = handle.body.ownerDocument ?? handle.root.ownerDocument
  const kit = createDialogKit(api, doc)
  const root = kit.element('div', 'clone-root')

  /* ── 选择摘要 ───────────────────────────────────────────────── */
  root.append(
    kit.note(
      'clone-selection',
      t('workbench.clone.selection', {
        members: chosen.memberCount,
        links: chosen.linkCount,
      }),
    ),
  )

  /* ── 单位 + 偏移 / 复制到点 ──────────────────────────────────── */
  const unitSelect = kit.select({
    className: 'clone-unit',
    options: LENGTH_UNITS.map((unit) => ({ value: unit.value, label: t(unit.labelKey) })),
    value: draft.unit,
  })
  root.append(
    kit.field({ label: t('workbench.clone.unit'), control: unitSelect, row: true }).element,
  )

  const moveTo = kit.checkbox({
    label: t('workbench.clone.move-to'),
    className: 'clone-move-to',
    checked: false,
    onChange: () => {
      draft.moveTo = moveTo.checked
      refreshPanels()
      schedulePreview()
    },
  })
  root.append(moveTo.element)

  const deltaInputs = ['x', 'y', 'z'].map((axis) =>
    kit.number({ className: `clone-dx-${axis}`, value: '0', step: 'any' }),
  )
  const deltaBlock = kit.element('div', 'clone-delta')
  for (const [index, labelKey] of ['dx', 'dy', 'dz'].entries()) {
    deltaBlock.append(
      kit.field({
        label: t(`workbench.clone.${labelKey}`),
        control: deltaInputs[index],
        row: true,
      }).element,
    )
  }
  root.append(deltaBlock)

  const toInputs = ['x', 'y', 'z'].map((axis) =>
    kit.number({ className: `clone-to-${axis}`, value: '0', step: 'any' }),
  )
  const toBlock = kit.element('div', 'clone-to')
  for (const [index, axis] of ['x', 'y', 'z'].entries()) {
    toBlock.append(
      kit.field({
        label: t(`workbench.clone.to.${axis}`),
        control: toInputs[index],
        row: true,
      }).element,
    )
  }
  root.append(toBlock)

  /* ── 附属对象开关 ────────────────────────────────────────────── */
  const copySupports = kit.checkbox({
    label: t('workbench.clone.copy-supports'),
    className: 'clone-copy-supports',
    checked: true,
    onChange: () => schedulePreview(),
  })
  const copyLoads = kit.checkbox({
    label: t('workbench.clone.copy-loads'),
    className: 'clone-copy-loads',
    checked: true,
    onChange: () => schedulePreview(),
  })
  const addToGroups = kit.checkbox({
    label: t('workbench.clone.add-to-groups'),
    className: 'clone-add-groups',
    checked: false,
    onChange: () => schedulePreview(),
  })
  // 三个开关各占一行（每行一个块级容器）：复选框自带说明文字，放进 `field`
  // 的窄标签列会把说明挤成两行；单独成行只依赖块级布局，不新增 CSS。
  const optionsBlock = kit.element('div', 'clone-options')
  for (const option of [copySupports, copyLoads, addToGroups]) {
    const row = kit.element('div', 'clone-option')
    row.append(option.element)
    optionsBlock.append(row)
  }
  root.append(optionsBlock)

  /* ── 影响预览 / warning / 错误 ───────────────────────────────── */
  const impact = kit.note('clone-impact', t('workbench.clone.preview.idle'))
  const warningsLine = kit.note('clone-warnings', '')
  warningsLine.hidden = true
  const errorLine = kit.note('clone-error', '', 'error')
  errorLine.hidden = true
  root.append(impact, warningsLine, errorLine)
  handle.body.append(root)

  // P155：焦点给正文第一个输入（不是标题栏的 ✕）。几何/生成类多字段表单
  // 不绑 Enter 提交——误按一次就移动/生成，代价太大。
  handle.focusInitial?.()

  /* ── footer ─────────────────────────────────────────────────── */
  const footer = doc.createElement('div')
  footer.className = 'bio-dialog-footer-actions'
  const cancelButton = kit.button({
    label: t('dialog.cancel'),
    className: 'clone-cancel',
    variant: 'secondary',
    onClick: () => handle.close(),
  })
  const applyButton = kit.button({
    label: t('workbench.clone.apply'),
    className: 'clone-apply',
    variant: 'primary',
    onClick: () => {
      void apply()
    },
  })
  // 锁定 / 求解中仍可打开查看参数与预览，只禁用提交。
  stopApplyLock = bindLockedButton(applyButton, store).stop
  footer.append(cancelButton.element, applyButton.element)
  handle.footer.append(footer)

  function readDraft() {
    return {
      ...draft,
      unit: unitSelect.value,
      moveTo: moveTo.checked,
      copySupports: copySupports.checked,
      copyLoads: copyLoads.checked,
      addToGroups: addToGroups.checked,
      delta: deltaInputs.map((input) => input.value),
      to: toInputs.map((input) => input.value),
    }
  }

  function setError(message) {
    const text = typeof message === 'string' ? message : ''
    errorLine.textContent = text
    errorLine.hidden = text === ''
  }

  function setWarnings(messages) {
    const list = Array.isArray(messages)
      ? messages.filter((item) => typeof item === 'string' && item !== '')
      : []
    warningsLine.textContent = list.join(' · ')
    warningsLine.hidden = list.length === 0
  }

  function refreshPanels() {
    deltaBlock.hidden = draft.moveTo
    toBlock.hidden = !draft.moveTo
  }

  function schedulePreview() {
    if (settled) return
    if (previewTimer !== null) clearTimeout(previewTimer)
    previewTimer = setTimeout(() => {
      previewTimer = null
      void refreshPreview()
    }, 200)
  }

  async function refreshPreview() {
    const built = buildClonePayload(readDraft())
    if (!built.ok) {
      setError(built.errors[0]?.message ?? '')
      impact.textContent = t('workbench.clone.preview.idle')
      setWarnings([])
      applyButton.setDisabled(true)
      return
    }
    setError('')
    if (typeof source.previewClone !== 'function') {
      impact.textContent = t('workbench.clone.preview-unavailable')
      setWarnings([])
      applyButton.setDisabled(applying)
      return
    }
    applyButton.setDisabled(true)
    impact.textContent = t('workbench.clone.preview.pending')
    let result
    try {
      result = await source.previewClone(built.payload)
    } catch (error) {
      result = {
        ok: false,
        error: { message: error instanceof Error ? error.message : String(error) },
      }
    }
    if (settled) return
    if (result === null || typeof result !== 'object' || result.ok !== true) {
      const issues = Array.isArray(result?.issues) ? result.issues : []
      // 内容级拒绝（400）带的是 `issues`（逐字段原因），优先级高于 `error.message`：
      // 桥接层对"有 HTTP 错误码但没有 error 对象"的响应会给一句通用的
      // "HTTP 400，没有可读原因"，那条不该盖住真正的领域原因。
      const message =
        (typeof issues[0]?.message === 'string' ? issues[0].message : undefined) ??
        (typeof result?.error?.message === 'string' && result.error.message !== ''
          ? result.error.message
          : undefined) ??
        t('workbench.clone.preview-failed')
      impact.textContent = t('workbench.clone.preview-failed')
      setError(message)
      setWarnings([])
      applyButton.setDisabled(true)
      return
    }
    const blocked = Array.isArray(result.blocked) ? result.blocked : []
    impact.textContent = describeClonePreview(result)
    setWarnings(result.warnings)
    if (blocked.length > 0) {
      setError(
        t('workbench.clone.blocked', {
          message:
            typeof blocked[0]?.message === 'string'
              ? blocked[0].message
              : t('workbench.clone.preview-failed'),
        }),
      )
      applyButton.setDisabled(true)
      return
    }
    setError('')
    applyButton.setDisabled(applying)
  }

  async function apply() {
    if (applying || settled) return
    const built = buildClonePayload(readDraft())
    if (!built.ok) {
      setError(built.errors[0]?.message ?? '')
      return
    }
    applying = true
    applyButton.setDisabled(true)
    setError('')
    let result
    try {
      result = await source.clone(built.payload)
    } catch (error) {
      result = {
        ok: false,
        error: { message: error instanceof Error ? error.message : String(error) },
      }
    }
    applying = false
    if (result === null || typeof result !== 'object' || result.ok !== true) {
      const issues = Array.isArray(result?.issues) ? result.issues : []
      // 内容级拒绝（400）带的是 `issues`（逐字段原因），优先级高于 `error.message`：
      // 桥接层对"有 HTTP 错误码但没有 error 对象"的响应会给一句通用的
      // "HTTP 400，没有可读原因"，那条不该盖住真正的领域原因。
      const message =
        (typeof issues[0]?.message === 'string' ? issues[0].message : undefined) ??
        (typeof result?.error?.message === 'string' && result.error.message !== ''
          ? result.error.message
          : undefined) ??
        t('workbench.clone.apply-failed')
      setError(message)
      applyButton.setDisabled(false)
      return
    }
    settled = true
    const counts = result.counts !== null && typeof result.counts === 'object' ? result.counts : {}
    const receipt = t('workbench.clone.applied', {
      members: Number.isFinite(counts.members) ? Number(counts.members) : 0,
      supports: Number.isFinite(counts.supports) ? Number(counts.supports) : 0,
      loads: Number.isFinite(counts.loads) ? Number(counts.loads) : 0,
    })
    api.notify?.(receipt, 'info')
    api.setStatus?.(receipt)
    handle.close()
    if (typeof source.reload === 'function') {
      try {
        await source.reload()
      } catch {
        // 刷新失败不掩盖写入成功：SSE 会再来一次；界面读的是快照。
      }
    }
    options.onApplied?.(result)
  }

  /* ── 事件绑定 ───────────────────────────────────────────────── */
  for (const input of [...deltaInputs, ...toInputs]) {
    input.native.addEventListener('input', () => schedulePreview())
  }
  unitSelect.native.addEventListener('change', () => {
    const next = unitSelect.value
    const previous = draft.unit
    for (const input of [...deltaInputs, ...toInputs]) {
      input.setValue(convertUnitValue(input.value, previous, next))
    }
    draft.unit = next
    schedulePreview()
  })
  copySupports.native.addEventListener('change', () => schedulePreview())
  copyLoads.native.addEventListener('change', () => schedulePreview())
  addToGroups.native.addEventListener('change', () => schedulePreview())

  // "复制到点"的初始值 = 当前包围盒中心（显示单位），一打开就是"不动"。
  for (const [index, input] of toInputs.entries()) {
    const meters = anchor?.[index]
    input.setValue(
      typeof meters === 'number'
        ? pretty(meters / unitScale(draft.unit))
        : '0',
    )
  }

  // 当前偏移以 0 起始：预览会提示"副本与原件完全重合"。
  for (const input of deltaInputs) input.setValue('0')
  refreshPanels()
  void refreshPreview()
  return handle
}
