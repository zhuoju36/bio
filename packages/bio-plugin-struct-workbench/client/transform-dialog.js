/**
 * **三维变换对话框**（P7.9）：移动 / 旋转选中对象（数值面板）。
 *
 * ## 为什么是数值面板而不是 Gizmo
 *
 * 视口手柄（Gizmo）是交互层的大工程量，且它的结果必须与数值面板**完全一致**
 * （设计文档 §3.1：数值面板是主路径）。本轮先把语义与写入路径做对：对话框
 * 只收集 pivot / 轴 / 角度 / 位移 / 单位 / 联动策略，判定全部交给服务端
 * `POST /api/struct/transform`（`dryRun: true` 取影响预览、不带 dryRun 才写）。
 *
 * ## 为什么影响预览要**问服务端**
 *
 * "移动 N 构件；拆开 M 处共享节点；与 K 个节点合并" 依赖节点簇的共享关系判定
 * （哪些坐标被几根构件引用、哪些对象在选中集里）。客户端再写一遍必然与执行
 * 结果漂移（设计文档 §3.2）——预览和写入都必须读**同一个** `planTransform`，
 * 所以预览也走 HTTP（`dryRun`），只是不写文档、不占撤销步。
 *
 * ## 单位
 *
 * 对话框里长度可以按 m / mm 输入，请求体一律是**米**（文档层 SI，ADR-0017）；
 * 切换单位时把已填的数值按比例换算，不悄悄丢掉用户刚输入的位移。
 * 旋转角用**度**（右手定则为正），与 API / AI 工具一致。
 *
 * ## 失败不关窗
 *
 * 锁定 422 / 变换后新出现文档 error / 参数非法都在窗口内显示服务端原文，用户
 * 改一下就能重试；关窗再弹 toast 会丢掉刚选好的参数。取消（含 Esc）不写任何
 * 东西——预览从来不是编辑。
 */

import { canOpenDialog, openWorkbenchDialog } from './dialog-open.js'
import { t } from './i18n.js'
import { createDialogKit } from './load-editor-dialog.js'
import { bindLockedButton } from './lock-rules.js'
import {
  findJoint,
  jointPointOf,
  memberJointIds,
  readPoint,
} from './nodes.js'

/** 对话框稳定 id（平台据此保证单实例 + 记忆位置）。 */
export const TRANSFORM_DIALOG_ID = 'struct-workbench.model.transform'

/** 变换种类（与 store 的 `TransformKind` 同集合；镜像本轮不做）。 */
export const TRANSFORM_KINDS = Object.freeze(['translate', 'rotate'])

/** 联动策略（与 store 的 `TransformMode` 同集合；缺省 auto）。 */
export const TRANSFORM_MODES = Object.freeze(['auto', 'linked', 'detach'])

/** 长度单位：显示值 × scale = 米。 */
export const LENGTH_UNITS = Object.freeze([
  { value: 'm', scale: 1, labelKey: 'workbench.transform.unit.m' },
  { value: 'mm', scale: 0.001, labelKey: 'workbench.transform.unit.mm' },
])

/** 单位 → "显示值到米"的比例（未知单位按米）。 */
export function unitScale(unit) {
  return unit === 'mm' ? 0.001 : 1
}

/** 读一个有限数；空串 / NaN / Infinity 返回 `undefined`（不猜 0）。 */
function numeric(value) {
  if (typeof value === 'number') return Number.isFinite(value) ? value : undefined
  if (typeof value !== 'string' || value.trim() === '') return undefined
  const parsed = Number(value)
  return Number.isFinite(parsed) ? parsed : undefined
}

function positiveId(value) {
  const id = Number(value)
  return Number.isInteger(id) && id > 0 ? id : undefined
}

/**
 * 当前选择 → 变换目标（`targets`）与规模摘要。
 *
 * 与视口 / 模型树的**同一份**选择状态（`store.state.selection` 主选中 +
 * `selectionSet` 多选集合）：
 *
 *  - `selectionSet.members` → `targets.memberIds`；
 *  - `selectionSet.nodes`（v7 joint id）→ 先按 `document.joints` 校验存在，再写
 *    `targets.jointIds`（**不**换成坐标）；
 *  - 主选中是连接 → `targets.linkIds`（视口一次只有一条主选中连接）。
 *
 * 结点 id 是 v7 的 joint 持久身份：直接发 id 才能区分拆开后的同坐标结点
 * （`splitJoint` 之后两个 joint 坐标相同、身份不同）。坐标只用于"移动到点"
 * 的参考点（`selectionPoints`），不再进请求体。
 *
 * 混合选择（构件 + 结点）按现有语义**两者都发**：构件目标移动它自己的全部
 * 结点，显式 joint 目标按"该结点的全部引用一起动"处理，由服务端同一套
 * `planTransform` 判定（不需要客户端猜先后）。
 *
 * @returns {{ targets: object, memberCount: number, nodeCount: number, linkCount: number }}
 */
export function selectionTargets(document, selection, selectionSet) {
  const memberIds = []
  for (const candidate of Array.isArray(selectionSet?.members) ? selectionSet.members : []) {
    const id = positiveId(candidate)
    if (id !== undefined && !memberIds.includes(id)) memberIds.push(id)
  }
  const nodeIds = []
  for (const candidate of Array.isArray(selectionSet?.nodes) ? selectionSet.nodes : []) {
    const id = positiveId(candidate)
    if (id !== undefined && !nodeIds.includes(id)) nodeIds.push(id)
  }
  const jointIds = []
  for (const id of nodeIds) {
    // 读不到 joint 的 selection id 不能变成目标（否则服务端会因"结点不存在"整条
    // 拒绝，用户只是点了一个已经删掉的结点）。
    if (findJoint(document, id) === undefined) continue
    jointIds.push(id)
  }
  const linkIds = []
  if (selection?.kind === 'link') {
    const id = positiveId(selection.id)
    if (id !== undefined) linkIds.push(id)
  }
  const targets = {
    ...(memberIds.length === 0 ? {} : { memberIds }),
    ...(linkIds.length === 0 ? {} : { linkIds }),
    ...(jointIds.length === 0 ? {} : { jointIds }),
  }
  return {
    targets,
    memberCount: memberIds.length,
    nodeCount: jointIds.length,
    linkCount: linkIds.length,
  }
}

/**
 * 选中对象的全部控制点（构件 `points` / `corners` / `vertices`、显式选中的
 * 节点坐标、连接端点）。
 *
 * 只用于"移动到点"的参考点（包围盒中心）——这是纯几何聚合，不涉及节点簇
 * 共享语义，因此可以放在客户端；共享 / 拆开判定仍然只由服务端算。
 */
export function selectionPoints(document, targets) {
  const points = []
  const memberIds = new Set(Array.isArray(targets?.memberIds) ? targets.memberIds : [])
  for (const member of Array.isArray(document?.members) ? document.members : []) {
    if (!memberIds.has(Number(member?.id))) continue
    // v7：构件的全部控制点 = `member.joints` 指向的 joint 坐标。
    for (const jointId of memberJointIds(member)) {
      const point = jointPointOf(document, jointId)
      if (point !== undefined) points.push(point)
    }
  }
  for (const candidate of Array.isArray(targets?.points) ? targets.points : []) {
    const point = readPoint(candidate)
    if (point !== undefined) points.push(point)
  }
  const linkIds = new Set(Array.isArray(targets?.linkIds) ? targets.linkIds : [])
  // v7：Link 在 `members`（`kind:'link'`）；刚性连接两端是 joint id。
  for (const member of Array.isArray(document?.members) ? document.members : []) {
    if (member?.kind !== 'link' || !linkIds.has(Number(member?.id))) continue
    for (const jointId of memberJointIds(member)) {
      const point = jointPointOf(document, jointId)
      if (point !== undefined) points.push(point)
    }
  }
  for (const rigidLink of Array.isArray(document?.rigidLinks) ? document.rigidLinks : []) {
    if (!linkIds.has(Number(rigidLink?.id))) continue
    for (const jointId of [rigidLink?.master, rigidLink?.slave]) {
      const point = jointPointOf(document, jointId)
      if (point !== undefined) points.push(point)
    }
  }
  return points
}

/** 一组点的包围盒中心；没有点时返回 `undefined`（"移动到点"据此报错）。 */
export function selectionAnchor(points) {
  const list = Array.isArray(points) ? points.filter((point) => readPoint(point) !== undefined) : []
  if (list.length === 0) return undefined
  let minX = Infinity
  let minY = Infinity
  let minZ = Infinity
  let maxX = -Infinity
  let maxY = -Infinity
  let maxZ = -Infinity
  for (const point of list) {
    minX = Math.min(minX, point[0])
    minY = Math.min(minY, point[1])
    minZ = Math.min(minZ, point[2])
    maxX = Math.max(maxX, point[0])
    maxY = Math.max(maxY, point[1])
    maxZ = Math.max(maxZ, point[2])
  }
  return [(minX + maxX) / 2, (minY + maxY) / 2, (minZ + maxZ) / 2]
}

/**
 * 对话框状态 → `POST /api/struct/transform` 的请求体（纯函数）。
 *
 * 长度输入按 `draft.unit` 换算成**米**（文档层 SI）；角度保持度。
 * "移动到点"用 `draft.anchor`（选中对象包围盒中心，米）作参考点：位移 =
 * 目标点 − 参考点。这样"把这块挪到 (x,y,z)"的语义是"包围盒中心落到该点"，
 * 不依赖用户再挑一个角点。
 *
 * @returns {{ ok: boolean, payload?: object, errors: { field: string, message: string }[] }}
 */
export function buildTransformPayload(draft = {}) {
  const errors = []
  const need = (value, field, label) => {
    const parsed = numeric(value)
    if (parsed === undefined) {
      errors.push({ field, message: t('workbench.transform.invalid-number', { field: label }) })
    }
    return parsed
  }
  const kind = draft.kind === 'rotate' ? 'rotate' : 'translate'
  const scale = unitScale(draft.unit)
  const mode = TRANSFORM_MODES.includes(draft.mode) ? draft.mode : 'auto'
  const targets = draft.targets !== null && typeof draft.targets === 'object' ? draft.targets : {}

  if (kind === 'translate') {
    if (draft.moveTo === true) {
      const anchor = readPoint(draft.anchor)
      const tx = need(draft.to?.[0], 'to.x', t('workbench.transform.to.x'))
      const ty = need(draft.to?.[1], 'to.y', t('workbench.transform.to.y'))
      const tz = need(draft.to?.[2], 'to.z', t('workbench.transform.to.z'))
      if (anchor === undefined) {
        errors.push({ field: 'anchor', message: t('workbench.transform.no-anchor') })
      }
      if (errors.length > 0) return { ok: false, errors }
      const delta = [
        tx * scale - anchor[0],
        ty * scale - anchor[1],
        tz * scale - anchor[2],
      ]
      return { ok: true, payload: { kind, targets, mode, delta }, errors }
    }
    const dx = need(draft.delta?.[0], 'delta.x', t('workbench.transform.dx'))
    const dy = need(draft.delta?.[1], 'delta.y', t('workbench.transform.dy'))
    const dz = need(draft.delta?.[2], 'delta.z', t('workbench.transform.dz'))
    if (errors.length > 0) return { ok: false, errors }
    return {
      ok: true,
      payload: { kind, targets, mode, delta: [dx * scale, dy * scale, dz * scale] },
      errors,
    }
  }

  const angle = need(draft.angle, 'angle', t('workbench.transform.angle'))
  let pivot
  if (draft.pivotMode === 'origin') {
    pivot = [0, 0, 0]
  } else if (draft.pivotMode === 'point') {
    const x = need(draft.pivot?.[0], 'pivot.x', t('workbench.transform.pivot.x'))
    const y = need(draft.pivot?.[1], 'pivot.y', t('workbench.transform.pivot.y'))
    const z = need(draft.pivot?.[2], 'pivot.z', t('workbench.transform.pivot.z'))
    if (x !== undefined && y !== undefined && z !== undefined) {
      pivot = [x * scale, y * scale, z * scale]
    }
  }
  let axis
  if (draft.axisMode === 'x') axis = [1, 0, 0]
  else if (draft.axisMode === 'y') axis = [0, 1, 0]
  else if (draft.axisMode === 'z') axis = [0, 0, 1]
  else {
    const x = need(draft.axis?.[0], 'axis.x', t('workbench.transform.axis.x-vector'))
    const y = need(draft.axis?.[1], 'axis.y', t('workbench.transform.axis.y-vector'))
    const z = need(draft.axis?.[2], 'axis.z', t('workbench.transform.axis.z-vector'))
    if (x !== undefined && y !== undefined && z !== undefined) {
      if (x === 0 && y === 0 && z === 0) {
        errors.push({ field: 'axis', message: t('workbench.transform.axis-zero') })
      } else {
        axis = [x, y, z]
      }
    }
  }
  if (errors.length > 0) return { ok: false, errors }
  return {
    ok: true,
    payload: {
      kind,
      targets,
      mode,
      axis,
      angle,
      ...(pivot === undefined ? {} : { pivot }),
    },
    errors,
  }
}

/**
 * 服务端预览 → 一句影响预览（`移动 2 个构件、3 个节点；拆开 2 处共享节点`）。
 *
 * 计数口径来自 `result.counts`（`TransformCounts`），不在这里重算：合并 /
 * 拆开的数量只有服务端知道。
 */
export function describeTransformPreview(kind, result) {
  if (result === null || typeof result !== 'object') return ''
  const counts = result.counts !== null && typeof result.counts === 'object' ? result.counts : {}
  const number = (value) => (Number.isFinite(value) ? Number(value) : 0)
  const action = t(kind === 'rotate' ? 'workbench.transform.action.rotate' : 'workbench.transform.action.translate')
  const parts = [
    t('workbench.transform.preview.base', {
      action,
      members: number(counts.members),
      joints: number(counts.joints),
    }),
  ]
  if (number(counts.splitNodes) > 0) {
    parts.push(t('workbench.transform.preview.split', { count: number(counts.splitNodes) }))
  }
  if (number(counts.mergedNodes) > 0) {
    parts.push(t('workbench.transform.preview.merge', { count: number(counts.mergedNodes) }))
  }
  const links = number(counts.links) + number(counts.rigidLinks)
  if (links > 0) parts.push(t('workbench.transform.preview.links', { count: links }))
  if (number(counts.groupRefs) > 0) {
    parts.push(t('workbench.transform.preview.groups', { count: number(counts.groupRefs) }))
  }
  const separator = t('workbench.transform.preview.separator')
  const end = t('workbench.transform.preview.end')
  return `${parts.join(separator)}${end}`
}

/** 把一组数值输入从旧单位换算到新单位（保持物理量不变）。 */
export function convertUnitValue(value, fromUnit, toUnit) {
  const parsed = numeric(value)
  if (parsed === undefined) return value
  const factor = unitScale(fromUnit) / unitScale(toUnit)
  return String(Number((parsed * factor).toPrecision(12)))
}

const MODE_LABEL_KEYS = Object.freeze({
  auto: 'workbench.transform.mode.auto',
  linked: 'workbench.transform.mode.linked',
  detach: 'workbench.transform.mode.detach',
})

const PIVOT_LABEL_KEYS = Object.freeze({
  bbox: 'workbench.transform.pivot.bbox',
  origin: 'workbench.transform.pivot.origin',
  point: 'workbench.transform.pivot.point',
})

const AXIS_LABEL_KEYS = Object.freeze({
  x: 'workbench.transform.axis.x',
  y: 'workbench.transform.axis.y',
  z: 'workbench.transform.axis.z',
  custom: 'workbench.transform.axis.custom',
})

/** 按钮的"选中态"只换 variant class（不重建按钮，避免丢焦点 / 布局跳动）。 */
function setVariant(button, variant) {
  const element = button?.element
  if (element === undefined || element === null || !element.classList) return
  element.classList.remove('bio-ui-btn--primary', 'bio-ui-btn--secondary')
  element.classList.add(`bio-ui-btn--${variant}`)
}

/**
 * 打开三维变换对话框。
 *
 * @param {object} api 客户端插件 facade（`openDialog` 必需）
 * @param {{
 *   source?: object,
 *   store?: object,
 *   initial?: 'translate'|'rotate',
 *   onApplied?: (result: object) => void,
 * }} [options]
 * @returns {{ close: () => void } | undefined}
 */
export function openTransformDialog(api, options = {}) {
  if (!canOpenDialog(api)) {
    api?.notify?.(t('workbench.transform.dialog-unavailable'), 'error')
    return undefined
  }
  const source = options.source
  if (source === undefined || typeof source.transform !== 'function') {
    api.notify?.(t('workbench.transform.unavailable'), 'error')
    return undefined
  }
  const store = options.store
  let document
  try {
    document = typeof source.document === 'function' ? source.document() : {}
  } catch (error) {
    api.notify?.(
      t('workbench.transform.document-failed', { message: error instanceof Error ? error.message : String(error) }),
      'error',
    )
    return undefined
  }
  const selection = store?.state?.selection
  const selectionSet = store?.state?.selectionSet
  const chosen = selectionTargets(document, selection, selectionSet)
  if (chosen.memberCount + chosen.nodeCount + chosen.linkCount === 0) {
    api.notify?.(t('workbench.transform.empty-selection'), 'info')
    return undefined
  }
  const anchor = selectionAnchor(selectionPoints(document, chosen.targets))

  const draft = {
    kind: options.initial === 'rotate' ? 'rotate' : 'translate',
    mode: 'auto',
    unit: 'm',
    targets: chosen.targets,
    anchor,
    moveTo: false,
    pivotMode: 'bbox',
    axisMode: 'z',
  }

  let handle
  let settled = false
  let applying = false
  let stopApplyLock = () => {}
  try {
    handle = openWorkbenchDialog(api, {
      id: TRANSFORM_DIALOG_ID,
      title: t('workbench.transform.title'),
      description: t('workbench.transform.dialog-hint'),
      size: 'standard',
      // 短表单：参数只有三行 + 预览两句。standard 宽 520、高 460 刚好，
      // 之前 wide 档的 600 高会在预览下面留一大片空白。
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
      t('workbench.transform.dialog-failed', { message: error instanceof Error ? error.message : String(error) }),
      'error',
    )
    return undefined
  }

  const doc = handle.body.ownerDocument ?? handle.root.ownerDocument
  const kit = createDialogKit(api, doc)
  const root = kit.element('div', 'transform-root')

  /* ── 标题 + 选择摘要 ─────────────────────────────────────────── */
  const summary = kit.note(
    'transform-selection',
    t('workbench.transform.selection', {
      members: chosen.memberCount,
      nodes: chosen.nodeCount,
      links: chosen.linkCount,
    }),
  )
  root.append(summary)

  /* ── 操作 tab（移动 / 旋转） ─────────────────────────────────── */
  const tabs = kit.toolbar({ className: 'transform-tabs' })
  const translateTab = kit.button({
    label: t('workbench.transform.tab.move'),
    className: 'transform-tab-translate',
    variant: 'primary',
    onClick: () => switchKind('translate'),
  })
  const rotateTab = kit.button({
    label: t('workbench.transform.tab.rotate'),
    className: 'transform-tab-rotate',
    variant: 'secondary',
    onClick: () => switchKind('rotate'),
  })
  tabs.setChildren([translateTab.element, rotateTab.element])
  root.append(tabs.element)

  /* ── 联动策略 + 单位 ────────────────────────────────────────── */
  const modeSelect = kit.select({
    className: 'transform-mode',
    options: TRANSFORM_MODES.map((value) => ({ value, label: t(MODE_LABEL_KEYS[value]) })),
    value: draft.mode,
  })
  root.append(
    kit.field({ label: t('workbench.transform.mode'), control: modeSelect, row: true }).element,
  )
  const unitSelect = kit.select({
    className: 'transform-unit',
    options: LENGTH_UNITS.map((unit) => ({ value: unit.value, label: t(unit.labelKey) })),
    value: draft.unit,
  })
  root.append(
    kit.field({ label: t('workbench.transform.unit'), control: unitSelect, row: true }).element,
  )

  /* ── 移动面板 ───────────────────────────────────────────────── */
  const translatePanel = kit.element('div', 'transform-panel transform-panel-translate')
  const moveTo = kit.checkbox({
    label: t('workbench.transform.move-to'),
    className: 'transform-move-to',
    checked: false,
    onChange: () => {
      draft.moveTo = moveTo.checked
      refreshPanels()
      schedulePreview()
    },
  })
  translatePanel.append(moveTo.element)

  const deltaInputs = ['x', 'y', 'z'].map((axis) =>
    kit.number({ className: `transform-dx-${axis}`, value: '0', step: 'any' }),
  )
  const deltaFields = ['dx', 'dy', 'dz'].map((labelKey, index) =>
    kit.field({
      label: t(`workbench.transform.${labelKey}`),
      control: deltaInputs[index],
      row: true,
    }),
  )
  const deltaBlock = kit.element('div', 'transform-delta')
  deltaBlock.append(...deltaFields.map((field) => field.element))
  translatePanel.append(deltaBlock)

  const toInputs = ['x', 'y', 'z'].map((axis) =>
    kit.number({ className: `transform-to-${axis}`, value: '0', step: 'any' }),
  )
  const toFields = ['x', 'y', 'z'].map((axis, index) =>
    kit.field({
      label: t(`workbench.transform.to.${axis}`),
      control: toInputs[index],
      row: true,
    }),
  )
  const toBlock = kit.element('div', 'transform-to')
  toBlock.append(...toFields.map((field) => field.element))
  translatePanel.append(toBlock)
  root.append(translatePanel)

  /* ── 旋转面板 ───────────────────────────────────────────────── */
  const rotatePanel = kit.element('div', 'transform-panel transform-panel-rotate')
  const pivotSelect = kit.select({
    className: 'transform-pivot-mode',
    options: Object.entries(PIVOT_LABEL_KEYS).map(([value, key]) => ({ value, label: t(key) })),
    value: draft.pivotMode,
  })
  rotatePanel.append(
    kit.field({ label: t('workbench.transform.pivot'), control: pivotSelect, row: true }).element,
  )
  const pivotInputs = ['x', 'y', 'z'].map((axis) =>
    kit.number({ className: `transform-pivot-${axis}`, value: '0', step: 'any' }),
  )
  const pivotFields = ['x', 'y', 'z'].map((axis, index) =>
    kit.field({
      label: t(`workbench.transform.pivot.${axis}`),
      control: pivotInputs[index],
      row: true,
    }),
  )
  const pivotBlock = kit.element('div', 'transform-pivot')
  pivotBlock.append(...pivotFields.map((field) => field.element))
  rotatePanel.append(pivotBlock)

  const axisSelect = kit.select({
    className: 'transform-axis-mode',
    options: Object.entries(AXIS_LABEL_KEYS).map(([value, key]) => ({ value, label: t(key) })),
    value: draft.axisMode,
  })
  rotatePanel.append(
    kit.field({ label: t('workbench.transform.axis'), control: axisSelect, row: true }).element,
  )
  const axisInputs = ['x', 'y', 'z'].map((axis) =>
    kit.number({ className: `transform-axis-${axis}`, value: axis === 'z' ? '1' : '0', step: 'any' }),
  )
  const axisFields = ['x', 'y', 'z'].map((axis, index) =>
    kit.field({
      label: t(`workbench.transform.axis.${axis}-vector`),
      control: axisInputs[index],
      row: true,
    }),
  )
  const axisBlock = kit.element('div', 'transform-axis')
  axisBlock.append(...axisFields.map((field) => field.element))
  rotatePanel.append(axisBlock)

  const angleInput = kit.number({ className: 'transform-angle', value: '90', step: 'any' })
  rotatePanel.append(
    kit.field({ label: t('workbench.transform.angle'), control: angleInput, row: true }).element,
  )
  rotatePanel.append(kit.note('transform-angle-hint', t('workbench.transform.angle-hint')))
  root.append(rotatePanel)

  /* ── 影响预览 / warning / 错误 ───────────────────────────────── */
  const impact = kit.note('transform-impact', t('workbench.transform.preview.idle'))
  const warningsLine = kit.note('transform-warnings', '')
  warningsLine.hidden = true
  const errorLine = kit.note('transform-error', '', 'error')
  errorLine.hidden = true
  root.append(impact, warningsLine, errorLine)
  handle.body.append(root)

  // P155：焦点给第一个数值输入框（不是切换 Tab 或标题栏 ✕）。几何/生成类多字段表单
  // 不绑 Enter 提交——误按一次就移动/生成，代价太大。
  deltaInputs[0].focus?.()

  /* ── footer ─────────────────────────────────────────────────── */
  const footer = doc.createElement('div')
  footer.className = 'bio-dialog-footer-actions'
  const cancelButton = kit.button({
    label: t('dialog.cancel'),
    className: 'transform-cancel',
    variant: 'secondary',
    onClick: () => handle.close(),
  })
  const applyButton = kit.button({
    label: t('workbench.transform.apply'),
    className: 'transform-apply',
    variant: 'primary',
    onClick: () => {
      void apply()
    },
  })
  // 锁定 / 求解中只禁用提交；参数、页签与预览仍可查看。
  stopApplyLock = bindLockedButton(applyButton, store).stop
  footer.append(cancelButton.element, applyButton.element)
  handle.footer.append(footer)

  /* ── 状态同步 ───────────────────────────────────────────────── */
  function readDraft() {
    return {
      ...draft,
      // 下拉 / 复选框的**当前**值必须每次现读：`draft` 只保存"不属于输入框"的
      // 状态（kind / targets / anchor），pivot 与轴的选择是控件状态。
      mode: modeSelect.value,
      unit: unitSelect.value,
      moveTo: moveTo.checked,
      pivotMode: pivotSelect.value,
      axisMode: axisSelect.value,
      angle: angleInput.value,
      delta: deltaInputs.map((input) => input.value),
      to: toInputs.map((input) => input.value),
      pivot: pivotInputs.map((input) => input.value),
      axis: axisInputs.map((input) => input.value),
    }
  }

  function setError(message) {
    const text = typeof message === 'string' ? message : ''
    errorLine.textContent = text
    errorLine.hidden = text === ''
  }

  function setWarnings(messages) {
    const list = Array.isArray(messages) ? messages.filter((item) => typeof item === 'string' && item !== '') : []
    warningsLine.textContent = list.join(' · ')
    warningsLine.hidden = list.length === 0
  }

  function switchKind(kind) {
    if (draft.kind === kind) return
    draft.kind = kind
    setVariant(translateTab, kind === 'translate' ? 'primary' : 'secondary')
    setVariant(rotateTab, kind === 'rotate' ? 'primary' : 'secondary')
    refreshPanels()
    schedulePreview()
  }

  function refreshPanels() {
    const translating = draft.kind === 'translate'
    translatePanel.hidden = !translating
    rotatePanel.hidden = translating
    deltaBlock.hidden = draft.moveTo
    toBlock.hidden = !draft.moveTo
    pivotBlock.hidden = pivotSelect.value !== 'point'
    axisBlock.hidden = axisSelect.value !== 'custom'
  }

  /** 预览：服务端 dryRun（不写文档、不占撤销步）。 */
  let previewTimer = null
  let previewToken = 0
  function schedulePreview() {
    if (settled) return
    if (previewTimer !== null) clearTimeout(previewTimer)
    previewTimer = setTimeout(() => {
      previewTimer = null
      void refreshPreview()
    }, 200)
  }

  async function refreshPreview() {
    const built = buildTransformPayload(readDraft())
    if (!built.ok) {
      setError(built.errors[0]?.message ?? '')
      impact.textContent = t('workbench.transform.preview.idle')
      setWarnings([])
      applyButton.setDisabled(true)
      return
    }
    setError('')
    if (typeof source.previewTransform !== 'function') {
      impact.textContent = t('workbench.transform.preview-unavailable')
      setWarnings([])
      applyButton.setDisabled(applying)
      return
    }
    const token = (previewToken += 1)
    impact.textContent = t('workbench.transform.preview.pending')
    let result
    try {
      result = await source.previewTransform(built.payload)
    } catch (error) {
      result = {
        ok: false,
        error: { message: error instanceof Error ? error.message : String(error) },
      }
    }
    if (settled || token !== previewToken) return
    if (result === null || typeof result !== 'object' || result.ok !== true) {
      const issues = Array.isArray(result?.issues) ? result.issues : []
      const message =
        (typeof result?.error?.message === 'string' && result.error.message !== ''
          ? result.error.message
          : undefined) ??
        (typeof issues[0]?.message === 'string' ? issues[0].message : undefined) ??
        t('workbench.transform.preview-failed')
      impact.textContent = t('workbench.transform.preview-failed')
      setError(message)
      setWarnings([])
      applyButton.setDisabled(true)
      return
    }
    const blocked = Array.isArray(result.blocked) ? result.blocked : []
    impact.textContent = describeTransformPreview(draft.kind, result)
    setWarnings(result.warnings)
    if (blocked.length > 0) {
      setError(
        t('workbench.transform.blocked', {
          message:
            typeof blocked[0]?.message === 'string'
              ? blocked[0].message
              : t('workbench.transform.preview-failed'),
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
    const built = buildTransformPayload(readDraft())
    if (!built.ok) {
      setError(built.errors[0]?.message ?? '')
      return
    }
    applying = true
    applyButton.setDisabled(true)
    setError('')
    let result
    try {
      result = await source.transform(built.payload)
    } catch (error) {
      result = {
        ok: false,
        error: { message: error instanceof Error ? error.message : String(error) },
      }
    }
    applying = false
    if (result === null || typeof result !== 'object' || result.ok !== true) {
      const issues = Array.isArray(result?.issues) ? result.issues : []
      const message =
        (typeof result?.error?.message === 'string' && result.error.message !== ''
          ? result.error.message
          : undefined) ??
        (typeof issues[0]?.message === 'string' ? issues[0].message : undefined) ??
        t('workbench.transform.apply-failed')
      setError(message)
      applyButton.setDisabled(false)
      return
    }
    settled = true
    const counts = result.counts !== null && typeof result.counts === 'object' ? result.counts : {}
    const action = t(
      draft.kind === 'rotate'
        ? 'workbench.transform.action.rotate'
        : 'workbench.transform.action.translate',
    )
    const receipt = t('workbench.transform.applied', {
      action,
      members: Number.isFinite(counts.members) ? Number(counts.members) : 0,
      split: Number.isFinite(counts.splitNodes) ? Number(counts.splitNodes) : 0,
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
  for (const input of [...deltaInputs, ...toInputs, ...pivotInputs, ...axisInputs, angleInput]) {
    input.native.addEventListener('input', () => schedulePreview())
  }
  modeSelect.native.addEventListener('change', () => schedulePreview())
  pivotSelect.native.addEventListener('change', () => {
    refreshPanels()
    schedulePreview()
  })
  axisSelect.native.addEventListener('change', () => {
    refreshPanels()
    schedulePreview()
  })
  unitSelect.native.addEventListener('change', () => {
    const next = unitSelect.value
    const previous = draft.unit
    for (const input of [...deltaInputs, ...toInputs, ...pivotInputs]) {
      input.setValue(convertUnitValue(input.value, previous, next))
    }
    draft.unit = next
    schedulePreview()
  })

  // 「移动到点」的初始值 = 当前包围盒中心（显示单位），这样一打开就是"不动"。
  for (const [index, input] of toInputs.entries()) {
    const meters = anchor?.[index]
    input.setValue(
      typeof meters === 'number' ? String(Number((meters / unitScale(draft.unit)).toPrecision(12))) : '0',
    )
  }

  refreshPanels()
  void refreshPreview()
  return handle
}
