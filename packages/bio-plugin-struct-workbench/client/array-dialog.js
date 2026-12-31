/**
 * **阵列对话框**（P7.10）：线性（方向 + 间距） / 圆形（中心 + 轴 + 总角度）。
 *
 * ## 口径（与 store 的类型注释同一份）
 *
 * - `count` = **生成的副本份数，不含原件**；原件始终留在原位；
 * - 线性：第 k 份副本沿 `direction` 偏移 `spacing × k`；
 * - 圆形：第 k 份绕 `center` / `axis` 旋转 `totalAngle × k / count`（度）——
 *   角度步长是 `totalAngle / count`，总角度从**原件位置**到**最后一个副本**；
 * - 上限 200 份（超限由服务端显式拒绝，界面提前提示）。
 *
 * ## 为什么影响预览问服务端
 *
 * "将新建 N 构件、M 支座、K 荷载条目"取决于每份副本的几何与既有对象的引用
 * 关系；预览走 `POST /api/struct/array` 的 `dryRun: true`（不写文档、不占撤销步）。
 * 整批一条命令：撤销一次回退全部副本。
 *
 * ## 失败不关窗
 *
 * 参数非法 / 数量超限 / 锁定 422 / 阵列后新出现文档 error 都在窗口内显示服务端
 * 原文；取消不写任何东西。
 */

import { canOpenDialog, openWorkbenchDialog } from './dialog-open.js'
import { t } from './i18n.js'
import { createDialogKit } from './load-editor-dialog.js'
import { bindLockedButton } from './lock-rules.js'
import { selectionTargets } from './transform-dialog.js'

/** 对话框稳定 id（平台据此保证单实例 + 记忆位置）。 */
export const ARRAY_DIALOG_ID = 'struct-workbench.model.array'

/** 阵列种类（与 store 的 `ArrayKind` 同集合）。 */
export const ARRAY_KINDS = Object.freeze(['linear', 'circular'])

/** 方向 / 轴快捷选择（x/y/z 是单位向量；custom 用输入框）。 */
export const ARRAY_AXIS_MODES = Object.freeze(['x', 'y', 'z', 'custom'])

/** 副本份数上限（与 store 的 `MAX_ARRAY_COPIES` 对齐；超限由服务端显式拒绝）。 */
export const MAX_ARRAY_COPIES = 200

/** 读一个有限数；空串 / NaN / Infinity 返回 `undefined`（不猜 0）。 */
function numeric(value) {
  if (typeof value === 'number') return Number.isFinite(value) ? value : undefined
  if (typeof value !== 'string' || value.trim() === '') return undefined
  const parsed = Number(value)
  return Number.isFinite(parsed) ? parsed : undefined
}

function axisVector(mode) {
  if (mode === 'x') return [1, 0, 0]
  if (mode === 'y') return [0, 1, 0]
  if (mode === 'z') return [0, 0, 1]
  return undefined
}

/**
 * 对话框状态 → `POST /api/struct/array` 请求体（纯函数，便于单测）。
 *
 * 长度单位固定为**米**（阵列表格只填间距 / 中心，不提供单位切换——平移偏移
 * 已经可以在复制对话框里按 mm 输入，这里保持请求体与文档层同一口径）。
 *
 * @returns {{ ok: boolean, payload?: object, errors: { field: string, message: string }[] }}
 */
export function buildArrayPayload(draft = {}) {
  const errors = []
  const need = (value, field, label) => {
    const parsed = numeric(value)
    if (parsed === undefined) {
      errors.push({ field, message: t('workbench.array.invalid-number', { field: label }) })
    }
    return parsed
  }
  const memberIds = Array.isArray(draft.memberIds)
    ? draft.memberIds.filter((id) => Number.isInteger(Number(id)) && Number(id) > 0).map(Number)
    : []
  const linkIds = Array.isArray(draft.linkIds)
    ? draft.linkIds.filter((id) => Number.isInteger(Number(id)) && Number(id) > 0).map(Number)
    : []
  const kind = ARRAY_KINDS.includes(draft.kind) ? draft.kind : 'linear'
  const count = need(draft.count, 'count', t('workbench.array.count'))

  let direction
  let spacing
  let center
  let axis
  let totalAngle
  if (kind === 'linear') {
    const mode = ARRAY_AXIS_MODES.includes(draft.directionMode) ? draft.directionMode : 'x'
    const fixed = axisVector(mode)
    if (fixed !== undefined) {
      direction = fixed
    } else {
      const x = need(draft.direction?.[0], 'direction.x', t('workbench.array.direction.x'))
      const y = need(draft.direction?.[1], 'direction.y', t('workbench.array.direction.y'))
      const z = need(draft.direction?.[2], 'direction.z', t('workbench.array.direction.z'))
      if (x !== undefined && y !== undefined && z !== undefined) {
        if (x === 0 && y === 0 && z === 0) {
          errors.push({ field: 'direction', message: t('workbench.array.direction-zero') })
        } else {
          direction = [x, y, z]
        }
      }
    }
    spacing = need(draft.spacing, 'spacing', t('workbench.array.spacing'))
    if (spacing === 0) {
      errors.push({ field: 'spacing', message: t('workbench.array.spacing-zero') })
    }
  } else {
    const cx = need(draft.center?.[0], 'center.x', t('workbench.array.center.x'))
    const cy = need(draft.center?.[1], 'center.y', t('workbench.array.center.y'))
    const cz = need(draft.center?.[2], 'center.z', t('workbench.array.center.z'))
    if (cx !== undefined && cy !== undefined && cz !== undefined) center = [cx, cy, cz]
    const mode = ARRAY_AXIS_MODES.includes(draft.axisMode) ? draft.axisMode : 'z'
    const fixed = axisVector(mode)
    if (fixed !== undefined) {
      axis = fixed
    } else {
      const ax = need(draft.axis?.[0], 'axis.x', t('workbench.array.axis.x-vector'))
      const ay = need(draft.axis?.[1], 'axis.y', t('workbench.array.axis.y-vector'))
      const az = need(draft.axis?.[2], 'axis.z', t('workbench.array.axis.z-vector'))
      if (ax !== undefined && ay !== undefined && az !== undefined) {
        if (ax === 0 && ay === 0 && az === 0) {
          errors.push({ field: 'axis', message: t('workbench.array.axis-zero') })
        } else {
          axis = [ax, ay, az]
        }
      }
    }
    totalAngle = need(draft.totalAngle, 'totalAngle', t('workbench.array.total-angle'))
    if (totalAngle === 0) {
      errors.push({ field: 'totalAngle', message: t('workbench.array.total-angle-zero') })
    }
  }

  if (count !== undefined && count !== 0) {
    if (!Number.isInteger(count) || count < 1) {
      errors.push({ field: 'count', message: t('workbench.array.count-invalid') })
    } else if (count > MAX_ARRAY_COPIES) {
      errors.push({
        field: 'count',
        message: t('workbench.array.count-limit', { max: MAX_ARRAY_COPIES }),
      })
    }
  }
  if (errors.length > 0) return { ok: false, errors }
  if (memberIds.length === 0 && linkIds.length === 0) {
    return { ok: false, errors: [{ field: 'memberIds', message: t('workbench.array.empty-selection') }] }
  }

  return {
    ok: true,
    payload: {
      memberIds,
      ...(linkIds.length === 0 ? {} : { linkIds }),
      kind,
      ...(kind === 'linear' ? { direction, spacing } : { center, axis, totalAngle }),
      count,
      options: {
        copySupports: draft.copySupports !== false,
        copyLoads: draft.copyLoads !== false,
      },
    },
    errors,
  }
}

/**
 * 服务端预览 → 一句影响预览（`将新建 3 构件、3 支座、9 荷载条目（共 3 份副本）`）。
 *
 * 计数口径来自 `result.counts`（`ArrayCounts`，含 `copies` = 副本份数）。
 */
export function describeArrayPreview(result) {
  if (result === null || typeof result !== 'object') return ''
  const counts = result.counts !== null && typeof result.counts === 'object' ? result.counts : {}
  const number = (value) => (Number.isFinite(value) ? Number(value) : 0)
  const parts = [
    t('workbench.array.preview.base', {
      members: number(counts.members),
      supports: number(counts.supports),
      loads: number(counts.loads),
      copies: number(counts.copies),
    }),
  ]
  if (number(counts.links) > 0) {
    parts.push(t('workbench.array.preview.links', { count: number(counts.links) }))
  }
  if (number(counts.skipped) > 0) {
    parts.push(t('workbench.array.preview.skipped', { count: number(counts.skipped) }))
  }
  const separator = t('workbench.array.preview.separator')
  return parts.join(separator)
}

/**
 * 打开阵列对话框。
 *
 * @param {object} api 客户端插件 facade（`openDialog` 必需）
 * @param {{ source?: object, store?: object, onApplied?: (result: object) => void }} [options]
 * @returns {{ close: () => void } | undefined}
 */
export function openArrayDialog(api, options = {}) {
  if (!canOpenDialog(api)) {
    api?.notify?.(t('workbench.array.dialog-unavailable'), 'error')
    return undefined
  }
  const source = options.source
  if (source === undefined || typeof source.array !== 'function') {
    api.notify?.(t('workbench.array.unavailable'), 'error')
    return undefined
  }
  const store = options.store
  let document
  try {
    document = typeof source.document === 'function' ? source.document() : {}
  } catch (error) {
    api.notify?.(
      t('workbench.array.document-failed', {
        message: error instanceof Error ? error.message : String(error),
      }),
      'error',
    )
    return undefined
  }
  const chosen = selectionTargets(document, store?.state?.selection, store?.state?.selectionSet)
  // 阵列只接受构件：连接端点在每份副本里会随构件几何重映射，但"阵列连接"本身
  // 没有长度 / 方向的工程含义，本轮只阵列构件。
  if (chosen.memberCount === 0 && chosen.linkCount === 0) {
    api.notify?.(t('workbench.array.empty-selection'), 'info')
    return undefined
  }
  const draft = {
    memberIds: chosen.targets.memberIds ?? [],
    linkIds: chosen.targets.linkIds ?? [],
    kind: 'linear',
    directionMode: 'x',
    axisMode: 'z',
  }

  let handle
  let settled = false
  let applying = false
  let stopApplyLock = () => {}
  let previewTimer = null
  try {
    handle = openWorkbenchDialog(api, {
      id: ARRAY_DIALOG_ID,
      title: t('workbench.array.title'),
      description: t('workbench.array.dialog-hint'),
      size: 'wide',
      height: 520,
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
      t('workbench.array.dialog-failed', {
        message: error instanceof Error ? error.message : String(error),
      }),
      'error',
    )
    return undefined
  }

  const doc = handle.body.ownerDocument ?? handle.root.ownerDocument
  const kit = createDialogKit(api, doc)
  const root = kit.element('div', 'array-root')

  root.append(
    kit.note(
      'array-selection',
      t('workbench.array.selection', {
        members: chosen.memberCount,
        links: chosen.linkCount,
      }),
    ),
  )

  /* ── 阵列种类 ───────────────────────────────────────────────── */
  const kindSelect = kit.select({
    className: 'array-kind',
    options: ARRAY_KINDS.map((value) => ({ value, label: t(`workbench.array.kind.${value}`) })),
    value: draft.kind,
  })
  root.append(
    kit.field({ label: t('workbench.array.kind'), control: kindSelect, row: true }).element,
  )

  /* ── 线性面板 ───────────────────────────────────────────────── */
  const linearPanel = kit.element('div', 'array-panel array-panel-linear')
  const directionSelect = kit.select({
    className: 'array-direction-mode',
    options: ARRAY_AXIS_MODES.map((value) => ({
      value,
      label: t(`workbench.array.direction.${value}`),
    })),
    value: draft.directionMode,
  })
  linearPanel.append(
    kit.field({ label: t('workbench.array.direction'), control: directionSelect, row: true }).element,
  )
  const directionInputs = ['x', 'y', 'z'].map((axis) =>
    kit.number({ className: `array-direction-${axis}`, value: axis === 'x' ? '1' : '0', step: 'any' }),
  )
  const directionBlock = kit.element('div', 'array-direction')
  for (const [index, axis] of ['x', 'y', 'z'].entries()) {
    directionBlock.append(
      kit.field({
        label: t(`workbench.array.direction.${axis}-vector`),
        control: directionInputs[index],
        row: true,
      }).element,
    )
  }
  linearPanel.append(directionBlock)
  const spacingInput = kit.number({ className: 'array-spacing', value: '2', step: 'any' })
  linearPanel.append(
    kit.field({ label: t('workbench.array.spacing'), control: spacingInput, row: true }).element,
  )
  root.append(linearPanel)

  /* ── 圆形面板 ───────────────────────────────────────────────── */
  const circularPanel = kit.element('div', 'array-panel array-panel-circular')
  const centerInputs = ['x', 'y', 'z'].map((axis) =>
    kit.number({ className: `array-center-${axis}`, value: '0', step: 'any' }),
  )
  const centerBlock = kit.element('div', 'array-center')
  for (const [index, axis] of ['x', 'y', 'z'].entries()) {
    centerBlock.append(
      kit.field({
        label: t(`workbench.array.center.${axis}`),
        control: centerInputs[index],
        row: true,
      }).element,
    )
  }
  circularPanel.append(centerBlock)
  const axisSelect = kit.select({
    className: 'array-axis-mode',
    options: ARRAY_AXIS_MODES.map((value) => ({
      value,
      label: t(`workbench.array.axis.${value}`),
    })),
    value: draft.axisMode,
  })
  circularPanel.append(
    kit.field({ label: t('workbench.array.axis'), control: axisSelect, row: true }).element,
  )
  const axisInputs = ['x', 'y', 'z'].map((axis) =>
    kit.number({ className: `array-axis-${axis}`, value: axis === 'z' ? '1' : '0', step: 'any' }),
  )
  const axisBlock = kit.element('div', 'array-axis')
  for (const [index, axis] of ['x', 'y', 'z'].entries()) {
    axisBlock.append(
      kit.field({
        label: t(`workbench.array.axis.${axis}-vector`),
        control: axisInputs[index],
        row: true,
      }).element,
    )
  }
  circularPanel.append(axisBlock)
  const totalAngleInput = kit.number({ className: 'array-total-angle', value: '360', step: 'any' })
  circularPanel.append(
    kit.field({ label: t('workbench.array.total-angle'), control: totalAngleInput, row: true }).element,
  )
  root.append(circularPanel)

  /* ── 数量（两种阵列共用） ─────────────────────────────────────── */
  const countInput = kit.number({ className: 'array-count', value: '3', step: '1' })
  root.append(
    kit.field({
      label: t('workbench.array.count'),
      control: countInput,
      row: true,
      hint: t('workbench.array.count-hint', { max: MAX_ARRAY_COPIES }),
    }).element,
  )
  const limitHint = kit.note('array-limit-hint', t('workbench.array.limit-hint', { max: MAX_ARRAY_COPIES }))
  root.append(limitHint)

  /* ── 附属对象开关 ────────────────────────────────────────────── */
  const copySupports = kit.checkbox({
    label: t('workbench.array.copy-supports'),
    className: 'array-copy-supports',
    checked: true,
    onChange: () => schedulePreview(),
  })
  const copyLoads = kit.checkbox({
    label: t('workbench.array.copy-loads'),
    className: 'array-copy-loads',
    checked: true,
    onChange: () => schedulePreview(),
  })
  // 两个开关各占一行（理由同复制对话框：复选框说明文字不挤进 `field` 的标签列）。
  const optionsBlock = kit.element('div', 'array-options')
  for (const option of [copySupports, copyLoads]) {
    const row = kit.element('div', 'array-option')
    row.append(option.element)
    optionsBlock.append(row)
  }
  root.append(optionsBlock)

  /* ── 影响预览 / warning / 错误 ───────────────────────────────── */
  const impact = kit.note('array-impact', t('workbench.array.preview.idle'))
  const warningsLine = kit.note('array-warnings', '')
  warningsLine.hidden = true
  const errorLine = kit.note('array-error', '', 'error')
  errorLine.hidden = true
  // P155：说明放窗口标题下（description），正文不再重复一遍；错误/影响预览留在正文。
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
    className: 'array-cancel',
    variant: 'secondary',
    onClick: () => handle.close(),
  })
  const applyButton = kit.button({
    label: t('workbench.array.apply'),
    className: 'array-apply',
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
      kind: kindSelect.value,
      directionMode: directionSelect.value,
      axisMode: axisSelect.value,
      direction: directionInputs.map((input) => input.value),
      spacing: spacingInput.value,
      center: centerInputs.map((input) => input.value),
      axis: axisInputs.map((input) => input.value),
      totalAngle: totalAngleInput.value,
      count: countInput.value,
      copySupports: copySupports.checked,
      copyLoads: copyLoads.checked,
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
    const linear = kindSelect.value !== 'circular'
    linearPanel.hidden = !linear
    circularPanel.hidden = linear
    directionBlock.hidden = directionSelect.value !== 'custom'
    axisBlock.hidden = axisSelect.value !== 'custom'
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
    const built = buildArrayPayload(readDraft())
    if (!built.ok) {
      setError(built.errors[0]?.message ?? '')
      impact.textContent = t('workbench.array.preview.idle')
      setWarnings([])
      applyButton.setDisabled(true)
      return
    }
    setError('')
    if (typeof source.previewArray !== 'function') {
      impact.textContent = t('workbench.array.preview-unavailable')
      setWarnings([])
      applyButton.setDisabled(applying)
      return
    }
    applyButton.setDisabled(true)
    impact.textContent = t('workbench.array.preview.pending')
    let result
    try {
      result = await source.previewArray(built.payload)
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
        t('workbench.array.preview-failed')
      impact.textContent = t('workbench.array.preview-failed')
      setError(message)
      setWarnings([])
      applyButton.setDisabled(true)
      return
    }
    const blocked = Array.isArray(result.blocked) ? result.blocked : []
    impact.textContent = describeArrayPreview(result)
    setWarnings(result.warnings)
    if (blocked.length > 0) {
      setError(
        t('workbench.array.blocked', {
          message:
            typeof blocked[0]?.message === 'string'
              ? blocked[0].message
              : t('workbench.array.preview-failed'),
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
    const built = buildArrayPayload(readDraft())
    if (!built.ok) {
      setError(built.errors[0]?.message ?? '')
      return
    }
    applying = true
    applyButton.setDisabled(true)
    setError('')
    let result
    try {
      result = await source.array(built.payload)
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
        t('workbench.array.apply-failed')
      setError(message)
      applyButton.setDisabled(false)
      return
    }
    settled = true
    const counts = result.counts !== null && typeof result.counts === 'object' ? result.counts : {}
    const receipt = t('workbench.array.applied', {
      copies: Number.isFinite(counts.copies) ? Number(counts.copies) : 0,
      members: Number.isFinite(counts.members) ? Number(counts.members) : 0,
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
  for (const input of [
    ...directionInputs,
    ...centerInputs,
    ...axisInputs,
    spacingInput,
    totalAngleInput,
    countInput,
  ]) {
    input.native.addEventListener('input', () => schedulePreview())
  }
  kindSelect.native.addEventListener('change', () => {
    refreshPanels()
    schedulePreview()
  })
  directionSelect.native.addEventListener('change', () => {
    refreshPanels()
    schedulePreview()
  })
  axisSelect.native.addEventListener('change', () => {
    refreshPanels()
    schedulePreview()
  })
  copySupports.native.addEventListener('change', () => schedulePreview())
  copyLoads.native.addEventListener('change', () => schedulePreview())

  refreshPanels()
  void refreshPreview()
  return handle
}
