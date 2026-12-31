/**
 * **镜像复制对话框**（P7.11）：把选中构件 / 连接按平面反射生成**新 id** 副本。
 *
 * ## 镜像只是复制方式
 *
 * 反射只作用在**副本**上，原件逐位不动（设计文档 §10）。不做原地镜像：
 * 原地反射要同时改几何与手性，失败会破坏原模型；复制方式下失败整条回滚。
 *
 * ## 平面口径
 *
 * 快捷平面 X=0 / Y=0 / Z=0（point=[0,0,0]、normal=[1,0,0] 等）；自定义平面
 * 给 `point + normal`，法向内部归一化、不能是零向量。用户在这里填的是**米**，
 * 与文档层同一口径（镜像没有"长度单位"换算——平面位置不是尺寸输入）。
 *
 * ## 手性 / warning 必须由服务端给
 *
 * "将新建 N 构件、M 个非对称截面 warning" 取决于副本构件的截面形状、
 * 支座 / 荷载的锚点换端（frame 交换 i/j；三角面 j 端锚点无法保持）——客户端
 * 再算一遍必然与执行漂移。预览走 `POST /api/struct/mirror-copy` 的
 * `dryRun: true`（不写文档、不占撤销步），实体内镜像 / 平面非法 / 新引入
 * 文档 error 都在窗口内显示服务端原文。
 *
 * ## 失败不关窗
 *
 * 锁定 422 / 参数非法 / 实体内镜像 / 被拒绝的新引入 error 都原地显示；取消
 * （含 Esc）不写任何东西。
 */

import { canOpenDialog, openWorkbenchDialog } from './dialog-open.js'
import { t } from './i18n.js'
import { createDialogKit } from './load-editor-dialog.js'
import { bindLockedButton } from './lock-rules.js'
import { selectionTargets } from './transform-dialog.js'

/** 对话框稳定 id（平台据此保证单实例 + 记忆位置）。 */
export const MIRROR_DIALOG_ID = 'struct-workbench.model.mirror'

/** 平面快捷方式：X=0 / Y=0 / Z=0 / 自定义（与服务器 plane 同一语义）。 */
export const MIRROR_PLANE_MODES = Object.freeze(['x', 'y', 'z', 'custom'])

/** 快捷平面的法向（point 恒为原点）。 */
export function mirrorPlaneAxis(mode) {
  if (mode === 'x') return [1, 0, 0]
  if (mode === 'y') return [0, 1, 0]
  if (mode === 'z') return [0, 0, 1]
  return undefined
}

/** 读一个有限数；空串 / NaN / Infinity 返回 `undefined`（不猜 0）。 */
function numeric(value) {
  if (typeof value === 'number') return Number.isFinite(value) ? value : undefined
  if (typeof value !== 'string' || value.trim() === '') return undefined
  const parsed = Number(value)
  return Number.isFinite(parsed) ? parsed : undefined
}

/**
 * 对话框状态 → `POST /api/struct/mirror-copy` 请求体（纯函数，便于单测）。
 *
 * `plane` 与文档层同一口径（米、法向任意非零向量）；单位不在这里换算——
 * 平面位置不是"长度输入"，按 X=0 / Y=0 / Z=0 选即可，自定义时直接填米。
 *
 * @returns {{ ok: boolean, payload?: object, errors: { field: string, message: string }[] }}
 */
export function buildMirrorPayload(draft = {}) {
  const errors = []
  const need = (value, field, label) => {
    const parsed = numeric(value)
    if (parsed === undefined) {
      errors.push({ field, message: t('workbench.mirror.invalid-number', { field: label }) })
    }
    return parsed
  }
  const targets = draft.targets !== null && typeof draft.targets === 'object' ? draft.targets : {}
  const memberIds = Array.isArray(targets.memberIds)
    ? targets.memberIds.filter((id) => Number.isInteger(Number(id)) && Number(id) > 0).map(Number)
    : []
  const linkIds = Array.isArray(targets.linkIds)
    ? targets.linkIds.filter((id) => Number.isInteger(Number(id)) && Number(id) > 0).map(Number)
    : []
  if (memberIds.length === 0 && linkIds.length === 0) {
    return {
      ok: false,
      errors: [{ field: 'targets', message: t('workbench.mirror.empty-selection') }],
    }
  }

  const mode = MIRROR_PLANE_MODES.includes(draft.planeMode) ? draft.planeMode : 'x'
  let point
  let normal
  const fixed = mirrorPlaneAxis(mode)
  if (fixed !== undefined) {
    point = [0, 0, 0]
    normal = fixed
  } else {
    const px = need(draft.point?.[0], 'plane.point.x', t('workbench.mirror.point.x'))
    const py = need(draft.point?.[1], 'plane.point.y', t('workbench.mirror.point.y'))
    const pz = need(draft.point?.[2], 'plane.point.z', t('workbench.mirror.point.z'))
    if (px !== undefined && py !== undefined && pz !== undefined) point = [px, py, pz]
    const nx = need(draft.normal?.[0], 'plane.normal.x', t('workbench.mirror.normal.x'))
    const ny = need(draft.normal?.[1], 'plane.normal.y', t('workbench.mirror.normal.y'))
    const nz = need(draft.normal?.[2], 'plane.normal.z', t('workbench.mirror.normal.z'))
    if (nx !== undefined && ny !== undefined && nz !== undefined) {
      if (nx === 0 && ny === 0 && nz === 0) {
        errors.push({ field: 'plane.normal', message: t('workbench.mirror.normal-zero') })
      } else {
        normal = [nx, ny, nz]
      }
    }
  }
  if (errors.length > 0) return { ok: false, errors }

  return {
    ok: true,
    payload: {
      targets: {
        ...(memberIds.length === 0 ? {} : { memberIds }),
        ...(linkIds.length === 0 ? {} : { linkIds }),
      },
      plane: { point, normal },
      options: {
        copySupports: draft.copySupports !== false,
        copyLoads: draft.copyLoads !== false,
        addToGroups: draft.addToGroups === true,
      },
    },
    errors,
  }
}

const countOf = (value) => (Number.isFinite(value) ? Number(value) : 0)

/**
 * 服务端预览 → 一句影响预览
 * （`将新建 1 构件、1 支座、3 荷载条目；2 个非对称截面 warning`）。
 *
 * 计数口径来自 `result.counts`（`MirrorCounts`），不在这里重算；`asymmetricMembers`
 * 是非双对称截面的 warning 数（副本仍引用原截面，形状未被镜像）。
 */
export function describeMirrorPreview(result) {
  if (result === null || typeof result !== 'object') return ''
  const counts = result.counts !== null && typeof result.counts === 'object' ? result.counts : {}
  const parts = [
    t('workbench.mirror.preview.base', {
      members: countOf(counts.members),
      supports: countOf(counts.supports),
      loads: countOf(counts.loads),
    }),
  ]
  if (countOf(counts.links) > 0) {
    parts.push(t('workbench.mirror.preview.links', { count: countOf(counts.links) }))
  }
  if (countOf(counts.groups) > 0) {
    parts.push(t('workbench.mirror.preview.groups', { count: countOf(counts.groups) }))
  }
  if (countOf(counts.skipped) > 0) {
    parts.push(t('workbench.mirror.preview.skipped', { count: countOf(counts.skipped) }))
  }
  if (countOf(counts.asymmetricMembers) > 0) {
    parts.push(
      t('workbench.mirror.preview.asymmetric', { count: countOf(counts.asymmetricMembers) }),
    )
  }
  const separator = t('workbench.mirror.preview.separator')
  return parts.join(separator)
}

/**
 * 打开镜像复制对话框。
 *
 * @param {object} api 客户端插件 facade（`openDialog` 必需）
 * @param {{ source?: object, store?: object, onApplied?: (result: object) => void }} [options]
 * @returns {{ close: () => void } | undefined}
 */
export function openMirrorDialog(api, options = {}) {
  if (!canOpenDialog(api)) {
    api?.notify?.(t('workbench.mirror.dialog-unavailable'), 'error')
    return undefined
  }
  const source = options.source
  if (source === undefined || typeof source.mirror !== 'function') {
    api.notify?.(t('workbench.mirror.unavailable'), 'error')
    return undefined
  }
  const store = options.store
  let document
  try {
    document = typeof source.document === 'function' ? source.document() : {}
  } catch (error) {
    api.notify?.(
      t('workbench.mirror.document-failed', {
        message: error instanceof Error ? error.message : String(error),
      }),
      'error',
    )
    return undefined
  }
  const selection = store?.state?.selection
  const selectionSet = store?.state?.selectionSet
  const chosen = selectionTargets(document, selection, selectionSet)
  // 镜像复制与复制同一粒度的目标：构件 / 连接（节点不是文档实体）。
  if (chosen.memberCount === 0 && chosen.linkCount === 0) {
    api.notify?.(t('workbench.mirror.empty-selection'), 'info')
    return undefined
  }
  const targets = {
    ...(chosen.memberCount === 0 ? {} : { memberIds: chosen.targets.memberIds }),
    ...(chosen.linkCount === 0 ? {} : { linkIds: chosen.targets.linkIds }),
  }

  const draft = {
    targets,
    planeMode: 'x',
    point: ['0', '0', '0'],
    normal: ['1', '0', '0'],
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
      id: MIRROR_DIALOG_ID,
      title: t('workbench.mirror.title'),
      description: t('workbench.mirror.dialog-hint'),
      size: 'standard',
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
      t('workbench.mirror.dialog-failed', {
        message: error instanceof Error ? error.message : String(error),
      }),
      'error',
    )
    return undefined
  }

  const doc = handle.body.ownerDocument ?? handle.root.ownerDocument
  const kit = createDialogKit(api, doc)
  const root = kit.element('div', 'mirror-root')

  /* ── 选择摘要 + 平面 ─────────────────────────────────────────── */
  root.append(
    kit.note(
      'mirror-selection',
      t('workbench.mirror.selection', {
        members: chosen.memberCount,
        links: chosen.linkCount,
      }),
    ),
  )

  const planeSelect = kit.select({
    className: 'mirror-plane-mode',
    options: MIRROR_PLANE_MODES.map((value) => ({
      value,
      label: t(`workbench.mirror.plane.${value}`),
    })),
    value: draft.planeMode,
  })
  root.append(
    kit.field({ label: t('workbench.mirror.plane'), control: planeSelect, row: true }).element,
  )

  const pointInputs = ['x', 'y', 'z'].map((axis) =>
    kit.number({ className: `mirror-point-${axis}`, value: '0', step: 'any' }),
  )
  const normalInputs = ['x', 'y', 'z'].map((axis) =>
    kit.number({ className: `mirror-normal-${axis}`, value: '1', step: 'any' }),
  )
  const customBlock = kit.element('div', 'mirror-plane-custom')
  const pointBlock = kit.element('div', 'mirror-point')
  for (const [index, axis] of ['x', 'y', 'z'].entries()) {
    pointBlock.append(
      kit.field({
        label: t(`workbench.mirror.point.${axis}`),
        control: pointInputs[index],
        row: true,
      }).element,
    )
  }
  const normalBlock = kit.element('div', 'mirror-normal')
  for (const [index, axis] of ['x', 'y', 'z'].entries()) {
    normalBlock.append(
      kit.field({
        label: t(`workbench.mirror.normal.${axis}`),
        control: normalInputs[index],
        row: true,
      }).element,
    )
  }
  customBlock.append(
    pointBlock,
    normalBlock,
    kit.note('mirror-plane-hint', t('workbench.mirror.plane-hint')),
  )
  root.append(customBlock)

  /* ── 附属对象开关 ────────────────────────────────────────────── */
  const copySupports = kit.checkbox({
    label: t('workbench.mirror.copy-supports'),
    className: 'mirror-copy-supports',
    checked: true,
  })
  const copyLoads = kit.checkbox({
    label: t('workbench.mirror.copy-loads'),
    className: 'mirror-copy-loads',
    checked: true,
  })
  const addToGroups = kit.checkbox({
    label: t('workbench.mirror.add-to-groups'),
    className: 'mirror-add-groups',
    checked: false,
  })
  // 三个开关各占一行（与复制对话框同一布局口径：复选框自带说明文字）。
  const optionsBlock = kit.element('div', 'mirror-options')
  for (const option of [copySupports, copyLoads, addToGroups]) {
    const row = kit.element('div', 'mirror-option')
    row.append(option.element)
    optionsBlock.append(row)
  }
  root.append(optionsBlock)

  /* ── 影响预览 / warning / 错误 ──────────────────────────────── */
  const impact = kit.note('mirror-impact', t('workbench.mirror.preview.idle'))
  const warningsLine = kit.note('mirror-warnings', '')
  warningsLine.hidden = true
  const errorLine = kit.note('mirror-error', '', 'error')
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
    className: 'mirror-cancel',
    variant: 'secondary',
    onClick: () => handle.close(),
  })
  const applyButton = kit.button({
    label: t('workbench.mirror.apply'),
    className: 'mirror-apply',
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
      planeMode: planeSelect.value,
      point: pointInputs.map((input) => input.value),
      normal: normalInputs.map((input) => input.value),
      copySupports: copySupports.checked,
      copyLoads: copyLoads.checked,
      addToGroups: addToGroups.checked,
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
    customBlock.hidden = planeSelect.value !== 'custom'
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
    const built = buildMirrorPayload(readDraft())
    if (!built.ok) {
      setError(built.errors[0]?.message ?? '')
      impact.textContent = t('workbench.mirror.preview.idle')
      setWarnings([])
      applyButton.setDisabled(true)
      return
    }
    setError('')
    if (typeof source.previewMirror !== 'function') {
      impact.textContent = t('workbench.mirror.preview-unavailable')
      setWarnings([])
      applyButton.setDisabled(applying)
      return
    }
    applyButton.setDisabled(true)
    impact.textContent = t('workbench.mirror.preview.pending')
    let result
    try {
      result = await source.previewMirror(built.payload)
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
        t('workbench.mirror.preview-failed')
      impact.textContent = t('workbench.mirror.preview-failed')
      setError(message)
      setWarnings([])
      applyButton.setDisabled(true)
      return
    }
    const blocked = Array.isArray(result.blocked) ? result.blocked : []
    impact.textContent = describeMirrorPreview(result)
    setWarnings(result.warnings)
    if (blocked.length > 0) {
      setError(
        t('workbench.mirror.blocked', {
          message:
            typeof blocked[0]?.message === 'string'
              ? blocked[0].message
              : t('workbench.mirror.preview-failed'),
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
    const built = buildMirrorPayload(readDraft())
    if (!built.ok) {
      setError(built.errors[0]?.message ?? '')
      return
    }
    applying = true
    applyButton.setDisabled(true)
    setError('')
    let result
    try {
      result = await source.mirror(built.payload)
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
        t('workbench.mirror.apply-failed')
      setError(message)
      applyButton.setDisabled(false)
      return
    }
    settled = true
    const counts = result.counts !== null && typeof result.counts === 'object' ? result.counts : {}
    const receipt = t('workbench.mirror.applied', {
      members: countOf(counts.members),
      supports: countOf(counts.supports),
      loads: countOf(counts.loads),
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
  planeSelect.native.addEventListener('change', () => {
    const mode = planeSelect.value
    const fixed = mirrorPlaneAxis(mode)
    if (fixed !== undefined) {
      // 快捷平面把 point 归零：否则切回 X=0 还留着上一次自定义的 point，很容易误解。
      pointInputs.forEach((input) => input.setValue('0'))
      normalInputs.forEach((input, index) => input.setValue(String(fixed[index])))
    }
    draft.planeMode = mode
    refreshPanels()
    schedulePreview()
  })
  for (const input of [...pointInputs, ...normalInputs]) {
    input.native.addEventListener('input', () => schedulePreview())
  }
  for (const option of [copySupports, copyLoads, addToGroups]) {
    option.native.addEventListener('change', () => schedulePreview())
  }

  refreshPanels()
  void refreshPreview()
  return handle
}
