/**
 * **定义对话框**：材料 / 截面的编辑窗口（非模态，改完能立刻在画布上看到）。
 *
 * 两个窗口共用一套骨架：左列表 + 右表单 + footer（应用 / 确定 / 取消）。
 *
 * | 对话框 | 字段 | 校验 |
 * |---|---|---|
 * | 材料 | 名称 / 种类 / E(GPa) / ν / ρ / αT / 规范身份（灰显） / 从库导入 | E>0、ν∈(0,0.5)、ρ>0、αT>0、名称非空且不重名 |
 * | 截面 | 名称 / 形状 / 参数（由 schema 生成）/ 特性预览 / 从库导入 | 参数必填且为正、compute() 不抛错、名称非空且不重名 |
 *
 * ## 为什么是"左列表 + 右表单"
 *
 * 定义是**成组**出现的（十根梁可能共用三个截面）。没有左侧列表，用户每改一个
 * 截面都要关窗→选构件→开窗；有列表则"改完 C30 直接点 C40"只是两次点击。
 *
 * ## 参数行与预览从哪来
 *
 * 参数行**完全由 `SectionShapeSpec.params` 生成**、预览调同一个 `compute()`；
 * 本文件没有任何"矩形/工字形"分支（见 `definitions-model.js`）。形状元数据由
 * 宿主注入：浏览器里是 `loadSectionShapesFromVendor()`（动态 import 服务端下发
 * 的 `bio-struct-analysis` dist），测试里直接传替身。
 *
 * ## 错误分两层显示
 *
 *  - **校验错误**：输入框红框 + 表单内一行中文（footer 不放，避免和保存错误混）；
 *  - **服务端错误**（重名、被引用不能删、文档未打开…）：footer 里原样显示，
 *    **不关闭窗口**——用户改完可以直接重试（与轴网生成对话框同一约定）。
 *
 * ## 关闭守卫
 *
 * 有未应用的修改时，关闭前问一句（`options.confirm` 可注入；不引入依赖）。
 * 保存成功（应用/确定）后不再问。
 */

import { canOpenDialog, openWorkbenchDialog } from './dialog-open.js'
import { t } from './i18n.js'

import {
  MATERIAL_KIND_OPTIONS,
  blankMaterialDraft,
  blankSectionDraft,
  copyMaterialDraft,
  copySectionDraft,
  definitionRowLabel,
  editableShapes,
  findShapeSpec,
  formatSectionValue,
  libraryChoices,
  materialDraftOf,
  paramRows,
  parseLibraryChoice,
  parseNumberText,
  reshapeDraftParams,
  sectionDraftOf,
  shapeChoices,
  surfaceSectionAutoName,
  surfaceThicknessMmText,
  usageCount,
  validateMaterialDraft,
  validateSectionDraft,
} from './definitions-model.js'
import { createDialogKit, onDocumentChanged } from './load-editor-dialog.js'
import { resolveConfirm } from './dialog-confirm.js'
import { sectionOutline } from './section-outline.js'
import { formatNumber } from './units.js'

/** 两个窗口的稳定 id（平台按 id 保证单实例 + 记忆位置）。 */
export const DEFINITIONS_DIALOG_IDS = {
  material: 'struct-workbench.definitions.material',
  /** 框架截面（形状口径）。与面截面是**两个入口**，编辑时不能跨类。 */
  frameSection: 'struct-workbench.definitions.frame-section',
  /** 面截面（只有厚度）。 */
  surfaceSection: 'struct-workbench.definitions.surface-section',
}

/**
 * 对话框尺寸档位（CSS px）。
 *
 * 只给宽度档位，**不写 height**：定义表单的字段数随材料/形状变化（矩形 2 行、
 * H 型钢 6 行），写死高度要么短表单留下半屏空白、要么长表单把最后一行压到
 * footer 下方。交给对话框壳的 auto 高度（min 160 / max 88vh、body 滚动、
 * footer sticky）后，两种形态都由内容决定窗口高度。
 *
 * 宽度：材料表单单列，`wide`（720）；截面是"参数 + 特性预览"两栏，`xwide`（900）。
 */
const MATERIAL_DIALOG_SIZE = { size: 'wide' }
const SECTION_DIALOG_SIZE = { size: 'xwide' }

/**
 * 定义类表单的列宽（CSS px）。
 *
 * 为什么在调用方写死、而不是交给浏览器按内容自适应：一行一个参数的表单，
 * 标签列与控件列必须**跨行对齐**；用同一个 `labelWidth` 钉住标签列，控件
 * 左边缘才会落在同一条竖线上（见 Field/FormRow 的 labelWidth 契约）。
 * 数值列取该列可能出现的**包络宽度**（而不是让 30 与 2500 的输入框宽度
 * 各按当前值变化），否则垂直扫读时右边缘会一格一格跳。
 */
const MATERIAL_LABEL_WIDTH = 104
const SECTION_LABEL_WIDTH = 120
/** 材料数值列（E GPa / ν / ρ kg/m³ / αT 1/K / fy MPa）：按最长值取包络。 */
// 材料参数里「线膨胀系数」是 1e-5 量级（0.00001）：88px 时输入可用宽度约 68px，
// 实测 scrollWidth 84 > clientWidth 68 被截断。112px 与截面参数统一。
const MATERIAL_NUMBER_WIDTH = 112
/**
 * 截面尺寸列（界面单位 m，工程习惯填到 0.001 级；切到 mm 时最长约 5 位）。
 * 5 位数字 + 小数点约 42px，加输入框左右内边距与边框取 72px。
 */
// 截面参数是带小数的小数值（如 0.015 m）：72px 时数字输入框的可用宽度约 52px，
// 「0.015」会被截断（实测 scrollWidth 70 > clientWidth 52）。104px 留出 spinner
// 与 4 位小数的空间。
const SECTION_NUMBER_WIDTH = 112
/** 名称/牌号类文本按常见命名给宽；下拉按最长选项给宽。 */
const MATERIAL_NAME_WIDTH = 184
const MATERIAL_KIND_WIDTH = 120
const MATERIAL_NORM_WIDTH = 240
const SECTION_NAME_WIDTH = 200
const SECTION_SHAPE_WIDTH = 168

/**
 * 截面定义窗口的**表单两栏**样式。
 *
 * 为什么单独注入而不写进 `load-editor-dialog.js` 的 DIALOG_FORM_STYLES：
 * 两栏只服务定义窗口（材料窗口仍是单栏），并且另一个并行分支正在改
 * `load-editor-dialog.js`；把布局留在本文件可以把冲突面收敛到零。
 *
 * `flex-wrap` 而不是宽度媒体查询：对话框本身是固定 900 档，用户把浏览器缩到
 * 700 时媒体查询仍可能认为"够宽"，而 flex 是按**实际可用宽度**换行。主栏
 * 最小 320px、副栏最小 240px；装不下时副栏落到下方，主栏永远占满整行，
 * 不会把输入框挤出对话框。纵向滚动由 `.defs-form-pane` 已有的 overflow:auto
 * 负责，所以两栏都只设 `min-width: 0`，不设固定高度。
 */
const DEFINITIONS_LAYOUT_STYLES_ID = 'bio-workbench.definitions-layout'
const DEFINITIONS_LAYOUT_STYLES = `
.defs-form-columns {
  display: flex;
  flex-wrap: wrap;
  /* 右栏「特性」是高度基准：主栏（参数）矮时也拉伸到同一高度，参数卡再
     在里面 flex:1 撑满，而不是在主栏底部留一段灰底。 */
  align-items: stretch;
  gap: var(--bio-space-2) var(--bio-space-3);
  min-width: 0;
}
.defs-form-main,
.defs-form-aside {
  min-width: 0;
  display: flex;
  flex-direction: column;
  gap: var(--bio-space-1);
}
.defs-form-main { flex: 1 1 320px; min-height: 0; }
.defs-form-aside { flex: 1 1 240px; max-width: 320px; }
/* 参数卡撑满主栏剩余高度；内容超长时卡体自己滚动，不顶高对话框。 */
.defs-params-card {
  flex: 1 1 auto;
  min-height: 0;
  display: flex;
  flex-direction: column;
}
.defs-params-card > .bio-ui-card-body,
.defs-params-card > .bio-ui-card-body:only-child {
  flex: 1 1 auto;
  min-height: 0;
  overflow: auto;
}
`

/** 懒注入两栏样式；旧宿主没有 `injectStylesOnce` 时只失去布局，行为不变。 */
function ensureDefinitionsLayoutStyles(api, doc) {
  if (doc === null || doc === undefined) return
  const inject = api?.injectStylesOnce
  if (typeof inject !== 'function') return
  try {
    inject(DEFINITIONS_LAYOUT_STYLES_ID, DEFINITIONS_LAYOUT_STYLES, { doc })
  } catch (error) {
    console.warn('[bio-workbench-client] definitions layout style injection failed', error)
  }
}

/* ─────────────────────── 截面形状预览（SVG） ─────────────────────── */

/** SVG 命名空间：`doc.createElement('svg')` 在 HTML 文档里不是 SVG，必须用 NS。 */
const SVG_NAMESPACE = 'http://www.w3.org/2000/svg'

/** 预览画布尺寸与内边距（px，viewBox 坐标）。 */
const OUTLINE_VIEW = { width: 340, height: 190, padding: 36 }

/** 创建 SVG 元素（真实 DOM 用 createElementNS；测试替身只实现 createElement）。 */
function svgElement(doc, tag, attributes = {}) {
  const node =
    typeof doc.createElementNS === 'function'
      ? doc.createElementNS(SVG_NAMESPACE, tag)
      : doc.createElement(tag)
  for (const [name, value] of Object.entries(attributes)) node.setAttribute(name, String(value))
  return node
}

/** 预览的尺寸标注符号与数值（米）。没有该类标注时返回 null。 */
function outlineDimensionSpecs(shape, params) {
  const positive = (key) =>
    typeof params[key] === 'number' && Number.isFinite(params[key]) && params[key] > 0
      ? params[key]
      : undefined
  const b = positive('b')
  const h = positive('h')
  switch (shape) {
    case 'circle':
    case 'ring': {
      const d = positive('d')
      if (d === undefined) return null
      return { width: { symbol: 'd', value: d }, height: { symbol: 'd', value: d } }
    }
    case 'rect':
    case 'box': {
      if (b === undefined || h === undefined) return null
      return { width: { symbol: 'b', value: b }, height: { symbol: 'h', value: h } }
    }
    case 'h': {
      // 标上翼缘宽 b（不是包围盒宽：不等翼缘时下翼缘 bb 可能更宽）。
      if (b === undefined || h === undefined) return null
      return {
        width: { symbol: 'b', value: b, edge: 'top', from: -b / 2, to: b / 2 },
        height: { symbol: 'h', value: h },
      }
    }
    case 'tee': {
      const bf = positive('bf')
      if (bf === undefined || h === undefined) return null
      return {
        width: { symbol: 'bf', value: bf, edge: 'top', from: -bf / 2, to: bf / 2 },
        height: { symbol: 'h', value: h },
      }
    }
    case 'channel': {
      if (b === undefined || h === undefined) return null
      return { width: { symbol: 'b', value: b }, height: { symbol: 'h', value: h } }
    }
    case 'angle': {
      const a = positive('a')
      if (a === undefined || b === undefined) return null
      return { width: { symbol: 'b', value: b }, height: { symbol: 'a', value: a } }
    }
    case 'zed': {
      const tw = positive('tw')
      if (b === undefined || h === undefined || tw === undefined) return null
      // b 是"自腹板外表面量起"的翼缘宽：上翼缘从 −tw/2 伸到 b−tw/2。
      return {
        width: { symbol: 'b', value: b, edge: 'top', from: -tw / 2, to: b - tw / 2 },
        height: { symbol: 'h', value: h },
      }
    }
    default:
      return null
  }
}


/**
 * 显示 / 隐藏一块表单区域。
 *
 * 只设 `hidden` 不够：同页作者样式里的 `display:flex`（Card / FormRow）会覆盖
 * 浏览器默认的 `[hidden]{display:none}`，元素仍然占位可见。所以同时叠
 * `.bio-form-hidden`（`display:none !important`，见 DIALOG_FORM_STYLES）。
 */
function setFormSectionVisible(element, visible) {
  if (element === null || element === undefined) return
  element.hidden = visible !== true
  const tokens = String(element.className ?? '')
    .split(/\s+/)
    .filter((token) => token !== '' && token !== 'bio-form-hidden')
  if (visible !== true) tokens.push('bio-form-hidden')
  element.className = tokens.join(' ')
}

/** 把异常折成一行文本。 */
function messageOf(error) {
  return error instanceof Error ? error.message : String(error)
}

/**
 * 打开窗口骨架：标题栏 / 左列表 / 右表单 / footer 三按钮。
 *
 * 控件走 `createDialogKit`：有 `api.ui` 时用 bio-ui 原语，旧宿主退回同构原生
 * 控件。返回的 `handle` 仍是平台句柄；`frame.applyButton` 等字段保持元素形态，
 * 既有调用方（时程函数 / 质量源）直接 `addEventListener` / 改 `disabled` 仍有效。
 */
export function createDialogFrame(api, options) {
  // P155：确认统一走平台消息对话框（api.ui.confirm），不再退回原生 confirm。
  const confirmFn = resolveConfirm(api, options.confirm)
  const handle = openWorkbenchDialog(api, {
    id: options.id,
    title: options.title,
    // P155：尺寸统一走档位（compact/standard/wide/xwide），不再让每个调用方
    // 各写一个 px 宽度；显式 width/height 仍可覆盖（旧宿主/测试兼容）。
    size: options.size,
    width: options.width,
    height: options.height,
    // 有未应用修改时问一句；保存成功后调用方把 dirty 置 false，自然不再问。
    onBeforeClose: () => {
      if (!options.isDirty()) return true
      if (confirmFn === undefined) return true
      // 异步确认：onBeforeClose 支持 Promise，等待期间窗口保持打开。
      return confirmFn('修改尚未应用，确定关闭？', {
        title: '未应用的修改',
        detail: '关闭会丢弃本次编辑；已经保存的内容不受影响。',
        confirmLabel: '放弃修改',
      })
    },
    onClose: options.onClose,
  })

  const doc = handle.body.ownerDocument ?? handle.root.ownerDocument
  const kit = createDialogKit(api, doc)

  const root = kit.element('div', 'defs-root')

  const listPane = kit.element('section', 'defs-list-pane')
  const listHead = kit.element('div', 'defs-list-head')
  const listTitle = kit.element('div', 'defs-list-title', options.listTitle)

  const listNode = kit.element('div', 'defs-list')

  const listActions = kit.element('div', 'defs-list-actions')

  /**
   * 列表头右侧的图标动作（新建 / 复制 / 删除）。
   *
   * 为什么从"列表下方一排文字按钮"改到这里：底部按钮把列表高度吃掉一行，
   * 又和右侧表单页脚的「取消/确定」形成两条按钮带，视觉上分不清哪条属于
   * 列表。图标放在列表标题同一行，动作归属清楚，也省出一行列表高度。
   * 图标用内联 SVG（描边 currentColor），与功能区图标同一语言；文字留给
   * aria-label/title，不占宽度。
   */
  const iconAction = (className, label, svgBody, onClick, danger = false) => {
    const button = doc.createElement('button')
    button.type = 'button'
    button.className =
      `bio-ui-btn bio-ui-btn--icon bio-ui-btn--ghost bio-ui-btn--sm defs-icon-btn ${className}` +
      (danger ? ' is-danger' : '')
    button.title = label
    button.setAttribute('aria-label', label)
    button.innerHTML =
      '<svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" ' +
      'stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round">' +
      `${svgBody}</svg>`
    button.addEventListener('click', onClick)
    return button
  }

  const newButton = iconAction(
    'defs-new',
    options.newLabel.replace(/^\+\s*/, '') || '新建',
    '<path d="M12 5v14M5 12h14"/>',
    () => options.onNew(),
  )
  const copyButton = iconAction(
    'defs-copy',
    '复制',
    '<rect x="9" y="9" width="11" height="11" rx="1.5"/>' +
      '<path d="M5 15V5.5A1.5 1.5 0 0 1 6.5 4H16"/>',
    () => options.onCopy(),
  )
  const deleteButton = iconAction(
    'defs-delete',
    '删除',
    '<path d="M4 7h16M9 7V4.5h6V7M6.5 7l1 12.5h9l1-12.5"/>' +
      '<path d="M10 11v5M14 11v5"/>',
    () => options.onDelete(),
    true,
  )
  listActions.append(newButton, copyButton, deleteButton)
  listHead.append(listTitle, listActions)

  listPane.append(listHead, listNode)

  const formPane = kit.element('section', 'defs-form-pane')

  root.append(listPane, formPane)
  handle.body.append(root)

  const footerError = kit.element('span', 'defs-footer-error')
  const cancelControl = kit.button({
    label: t('dialog.cancel'),
    className: 'defs-cancel',
    size: 'sm',
    variant: 'secondary',
  })
  const applyControl = kit.button({
    label: t('dialog.apply'),
    className: 'defs-apply',
    size: 'sm',
    variant: 'secondary',
  })
  const confirmControl = kit.button({
    label: t('dialog.ok'),
    className: 'defs-confirm is-primary',
    size: 'sm',
    variant: 'primary',
  })
  handle.footer.append(
    footerError,
    cancelControl.element,
    applyControl.element,
    confirmControl.element,
  )

  /** 标题旁的"未应用"标记；关掉时传 null。 */
  const dirtyMark = kit.element('span', 'defs-dirty', '未应用')

  return {
    handle,
    doc,
    kit,
    root,
    listPane,
    listTitle,
    listNode,
    listActions,
    newButton,
    copyButton,
    deleteButton,
    formPane,
    footerError,
    cancelButton: cancelControl.element,
    applyButton: applyControl.element,
    confirmButton: confirmControl.element,
    applyControl,
    confirmControl,
    setApplyLabel(label) {
      applyControl.setLabel(label)
    },
    setConfirmLabel(label) {
      confirmControl.setLabel(label)
    },
    dirtyMark,
    confirm: confirmFn,
  }
}

/* ─────────────────────────── 通用绘制 ─────────────────────────── */

/**
 * 清掉一组控件的红框，再按错误清单标红。
 *
 * 参数是 `字段 → 控件句柄`（`setInvalid`）映射；也接受原生元素兜底（只改
 * `is-invalid` 类，红框由注入样式负责），不再写 `style.borderColor`。
 */
export function paintFieldErrors(controls, errors) {
  for (const control of controls.values()) {
    if (control === undefined || control === null) continue
    if (typeof control.setInvalid === 'function') {
      control.setInvalid(false)
      continue
    }
    control.className = String(control.className ?? '').replace(/\s*is-invalid/g, '')
  }
  for (const error of errors) {
    const control = controls.get(error.field)
    if (control === undefined || control === null) continue
    if (typeof control.setInvalid === 'function') control.setInvalid(true)
    else control.className = `${control.className} is-invalid`
  }
}

/** 更新"应用/确定"的可用性（非法参数时禁用提交）。 */
export function setSubmitEnabled(frame, enabled) {
  // 必须走原语句柄的 `setDisabled`：直接改元素 disabled 会被随后的
  // `setApplyLabel()`（内部 update → syncDisabled）按旧 state 复位。
  if (typeof frame.applyControl?.setDisabled === 'function') {
    frame.applyControl.setDisabled(!enabled)
  } else {
    frame.applyButton.disabled = !enabled
  }
  if (typeof frame.confirmControl?.setDisabled === 'function') {
    frame.confirmControl.setDisabled(!enabled)
  } else {
    frame.confirmButton.disabled = !enabled
  }
}

/** 列表项：`名称（引用数）`，当前项高亮。 */
function renderDefinitionList(frame, definitions, usage, kind, currentId, onSelect) {
  const { kit } = frame
  frame.listNode.replaceChildren()
  if (!Array.isArray(definitions) || definitions.length === 0) {
    frame.listNode.append(kit.note('defs-list-empty', '还没有定义，点「新建」创建。'))
    return
  }
  for (const definition of definitions) {
    const active = definition?.id === currentId
    const row = kit.button({
      label: definitionRowLabel(definition, usage, kind),
      className: `defs-list-item${active ? ' is-active' : ''}`,
      variant: 'ghost',
      size: 'sm',
      onClick: () => onSelect(definition?.id),
    })
    row.element.value = String(definition?.id ?? '')
    frame.listNode.append(row.element)
  }
}
/* ─────────────────────────── 材料对话框 ─────────────────────────── */

/**
 * 打开材料定义对话框。
 *
 * @param {object} api 客户端插件 facade（必须有 `openDialog`；`notify`/`setStatus` 可选）
 * @param {{source?: object, confirm?: (message: string) => boolean,
 *   openLibrary?: boolean}} [options] `openLibrary: true` 时打开后直接展开「从库导入」
 * @returns {object | undefined} 平台对话框句柄；宿主不支持编辑时返回 undefined
 */
export function openMaterialDialog(api, options = {}) {
  if (!canOpenDialog(api)) {
    throw new Error('openMaterialDialog 需要对话框能力（api.openDialogShell / api.openDialog）：请在客户端插件 facade 上转发平台对话框能力。')
  }
  const source = resolveSource(api, options)
  if (source === undefined || typeof source.definitions !== 'function' || typeof source.saveMaterial !== 'function') {
    api.notify?.(
      '材料定义：结构工作台数据源没有定义编辑能力（缺 definitions / saveMaterial）。' +
        '请确认宿主已升级 /api/struct/definitions，并给 api.structWorkbench 接上定义命令客户端。',
      'error',
    )
    return undefined
  }

  let snapshot = null
  let currentId = null
  let draft = blankMaterialDraft()
  let dirty = false
  let saving = false
  let closed = false
  /** 文档变更订阅的解除函数；`onClose` 里调用（对话框可能被 ✕ / Esc / 确定关掉）。 */
  let disposeDocumentChanged = () => {}

  const frame = createDialogFrame(api, {
    id: DEFINITIONS_DIALOG_IDS.material,
    title: '定义材料',
    ...MATERIAL_DIALOG_SIZE,
    listTitle: '材料',
    newLabel: '+ 新建',
    confirm: options.confirm,
    isDirty: () => dirty && !closed,
    onClose: () => {
      closed = true
      disposeDocumentChanged()
      disposeDocumentChanged = () => {}
    },
    onNew: async () => {
      if (!(await confirmDiscard())) return
      currentId = null
      draft = blankMaterialDraft()
      dirty = false
      renderForm()
      renderList()
    },
    onCopy: async () => {
      if (!(await confirmDiscard())) return
      currentId = null
      draft = copyMaterialDraft(draft)
      dirty = true
      renderForm()
      renderList()
    },
    onDelete: () => {
      void removeCurrent()
    },
  })
  const kit = frame.kit

  /* ── 字段 ─────────────────────────────────────────────── */

  const nameInput = kit.text({
    className: 'defs-name',
    placeholder: '如 C30 / Q355',
    width: MATERIAL_NAME_WIDTH,
  })
  const kindSelect = kit.select({
    className: 'defs-kind',
    options: MATERIAL_KIND_OPTIONS,
    value: 'concrete',
    width: MATERIAL_KIND_WIDTH,
  })
  // 数值控件一律 `row:true` + 按内容宽（见上面的列宽常量）：不撑满整列，
  // 单位后缀才会留在输入框右侧而不是换到下一行。
  const eInput = kit.number({ className: 'defs-E', width: MATERIAL_NUMBER_WIDTH })
  eInput.native.step = '0.1'
  const nuInput = kit.number({ className: 'defs-nu', width: MATERIAL_NUMBER_WIDTH })
  nuInput.native.step = '0.01'
  const densityInput = kit.number({ className: 'defs-density', width: MATERIAL_NUMBER_WIDTH })
  densityInput.native.step = '1'
  const alphaInput = kit.number({ className: 'defs-alphaT', width: MATERIAL_NUMBER_WIDTH })
  alphaInput.native.step = 'any'
  // J2 本构参数（P5.2b）：文档层 Pa，界面按 MPa 输入 / 显示。
  const fyInput = kit.number({ className: 'defs-fy', width: MATERIAL_NUMBER_WIDTH })
  fyInput.native.step = '1'
  const hardeningInput = kit.number({ className: 'defs-hardening', width: MATERIAL_NUMBER_WIDTH })
  hardeningInput.native.step = '1'

  const fields = new Map([
    ['name', nameInput],
    ['kind', kindSelect],
    ['E', eInput],
    ['nu', nuInput],
    ['density', densityInput],
    ['alphaT', alphaInput],
    ['fy', fyInput],
    ['hardening', hardeningInput],
  ])

  const fieldsError = kit.note('defs-fields-error', '', 'error')

  const normSelect = kit.select({
    className: 'defs-norm',
    options: [{ value: '', label: '未指定（装规范插件后可填）' }],
    value: '',
    disabled: true,
    width: MATERIAL_NORM_WIDTH,
  })
  // 为什么把"为什么灰显"从卡片下方的常显说明迁进 `help`：卡片标题已经写了
  // 「只做标注，不影响求解」，再常显一句话只是重复；但"当前 profile 没装规范
  // 插件"是用户想了解才展开的补充，放在「?」里既不占参数行，也仍可键盘到达。
  const normRow = kit.field({
    label: '牌号',
    control: normSelect,
    row: true,
    labelWidth: MATERIAL_LABEL_WIDTH,
    help: '当前 profile 未装配规范插件：牌号只做标注，不影响求解。',
  })

  const usageText = kit.note('defs-usage', '')

  const importButton = kit.button({
    label: '从库导入…',
    className: 'defs-import',
    size: 'sm',
    variant: 'secondary',
    onClick: () => {
      void openLibraryPicker()
    },
  })
  const importArea = kit.element('div', 'defs-import-area')

  // 分组用 Card 原语：标题/边框/内边距统一由卡片提供，不再手写分隔线。
  const physicalCard = kit.card({ title: '物理属性（驱动分析）', className: 'defs-group' })
  physicalCard.body.append(
    kit.field({ label: '弹性模量 E', control: eInput, unit: 'GPa', row: true, labelWidth: MATERIAL_LABEL_WIDTH }).element,
    kit.field({ label: '泊松比 ν', control: nuInput, unit: '—', row: true, labelWidth: MATERIAL_LABEL_WIDTH }).element,
    kit.field({ label: '密度 ρ', control: densityInput, unit: 'kg/m³', row: true, labelWidth: MATERIAL_LABEL_WIDTH }).element,
    kit.field({ label: '线膨胀系数 αT', control: alphaInput, unit: '1/K', row: true, labelWidth: MATERIAL_LABEL_WIDTH }).element,
  )
  // 材料非线性（J2 实体，P5.2b）：可选参数。填了 fy 才能做材料非线性分析；
  // 只做弹性分析可以不填，所以不放在"必填物理属性"卡片里。
  const fyNote = kit.note(
    'defs-fy-note',
    '材料非线性（J2 实体）分析需要屈服强度 fy；只做弹性分析可不填。单位为 MPa（1 MPa = 1e6 Pa）。',
    'muted',
  )
  const nonlinearCard = kit.card({
    title: '材料非线性（可选，J2 实体）',
    className: 'defs-group',
  })
  nonlinearCard.body.append(
    kit.field({ label: '屈服强度 fy', control: fyInput, unit: 'MPa', row: true, labelWidth: MATERIAL_LABEL_WIDTH }).element,
    // 「缺省 0 = 理想塑性」是补充说明（不是必须常显的取值约束）：收进「?」
    // 后单位后缀只剩 MPa，参数行不会被括号里的长解释撑宽/换行。
    kit.field({
      label: '硬化模量 H',
      control: hardeningInput,
      unit: 'MPa',
      help: '缺省 0 = 理想塑性：不设硬化段，屈服后应力不再提高。',
      row: true,
      labelWidth: MATERIAL_LABEL_WIDTH,
    }).element,
    fyNote,
  )
  const normCard = kit.card({
    title: '规范身份（只做标注，不影响求解）',
    className: 'defs-group',
  })
  normCard.body.append(normRow.element)

  frame.formPane.append(
    kit.field({ label: '名称', control: nameInput, row: true, labelWidth: MATERIAL_LABEL_WIDTH }).element,
    kit.field({ label: '种类', control: kindSelect, row: true, labelWidth: MATERIAL_LABEL_WIDTH }).element,
    physicalCard.element,
    nonlinearCard.element,
    fieldsError,
    normCard.element,
    importButton.element,
    importArea,
    usageText,
  )

  /* ── 交互 ─────────────────────────────────────────────── */

  async function confirmDiscard() {
    if (!dirty) return true
    if (frame.confirm === undefined) return true
    return (
      (await frame.confirm('修改尚未应用，确定丢弃？', {
        title: '未应用的修改',
        detail: '继续会丢弃当前表单里的改动。',
        confirmLabel: '丢弃修改',
        tone: 'danger',
      })) === true
    )
  }

  for (const [field, input] of fields) {
    const update = () => {
      draft[field] = input.value
      dirty = true
      refresh()
    }
    input.native.addEventListener('input', update)
    input.native.addEventListener('change', update)
  }

  frame.cancelButton.addEventListener('click', () => {
    frame.handle.close()
  })
  frame.applyButton.addEventListener('click', () => {
    void save(false)
  })
  frame.confirmButton.addEventListener('click', () => {
    void save(true)
  })

  function currentValidation() {
    return validateMaterialDraft(draft, {
      ...(snapshot === null ? {} : { materials: snapshot.materials }),
      ...(currentId === null ? {} : { selfId: currentId }),
    })
  }

  function refresh() {
    const validation = currentValidation()
    paintFieldErrors(fields, validation.errors)
    fieldsError.textContent = validation.errors[0]?.message ?? ''
    setSubmitEnabled(frame, !saving && validation.errors.length === 0)
    frame.setApplyLabel(saving ? t('workbench.dialog.saving') : t('dialog.apply'))
    frame.setConfirmLabel(saving ? t('workbench.dialog.saving') : t('dialog.ok'))
    frame.copyButton.disabled = saving
    frame.deleteButton.disabled = saving || currentId === null
    importButton.setDisabled(saving)
    frame.handle.setTitleSuffix(dirty ? frame.dirtyMark : null)
    updateFyNote()
    updateUsage()
  }

  function updateFyNote() {
    const fyText = typeof draft.fy === 'string' ? draft.fy.trim() : ''
    if (fyText === '') {
      fyNote.textContent =
        '材料非线性（J2 实体）分析需要屈服强度 fy；只做弹性分析可不填。单位为 MPa（1 MPa = 1e6 Pa）。'
      return
    }
    const fyMpa = Number(fyText)
    if (!Number.isFinite(fyMpa) || fyMpa <= 0) {
      fyNote.textContent = '屈服强度 fy 必须为正（MPa）。'
      return
    }
    const hardeningText = typeof draft.hardening === 'string' ? draft.hardening.trim() : ''
    const hardeningMpa = hardeningText === '' ? 0 : Number(hardeningText)
    const hardeningPart =
      Number.isFinite(hardeningMpa) && hardeningMpa >= 0
        ? `H = ${hardeningText === '' ? '0（理想塑性）' : `${hardeningText} MPa`}`
        : 'H 必须为非负数（MPa）'
    fyNote.textContent =
      `换算：fy = ${fyText} MPa = ${fyMpa * 1e6} Pa；${hardeningPart}。` +
      '仅在材料非线性（J2 实体）分析中使用。'
  }

  function updateUsage() {
    if (snapshot === null) {
      usageText.textContent = ''
      return
    }
    if (currentId === null) {
      usageText.textContent = draft.name.trim() === '' ? '' : '新定义：保存后才会被构件引用。'
      return
    }
    usageText.textContent = `被 ${usageCount(snapshot.usage, 'material', currentId)} 根构件引用。`
  }

  function renderForm() {
    nameInput.setValue(draft.name)
    kindSelect.setValue(draft.kind)
    eInput.setValue(draft.E)
    nuInput.setValue(draft.nu)
    densityInput.setValue(draft.density)
    alphaInput.setValue(draft.alphaT)
    fyInput.setValue(draft.fy)
    hardeningInput.setValue(draft.hardening)
    refresh()
  }

  function renderList() {
    const materials = snapshot === null ? [] : snapshot.materials
    renderDefinitionList(frame, materials, snapshot?.usage, 'material', currentId, async (id) => {
      if (id === currentId) return
      if (!(await confirmDiscard())) return
      selectMaterial(id)
    })
  }

  function selectMaterial(id) {
    const materials = snapshot === null ? [] : snapshot.materials
    const material = materials.find((item) => item?.id === id)
    if (material === undefined) return
    currentId = material.id
    draft = materialDraftOf(material)
    dirty = false
    renderForm()
    renderList()
  }

  async function reload(selectId) {
    const result = await source.definitions()
    if (closed) return
    if (!result?.ok) {
      frame.listNode.replaceChildren(
        kit.note('defs-list-error', `读取定义失败：${result?.error?.message ?? '未知原因'}`, 'error'),
      )
      return
    }
    snapshot = result.definitions
    renderList()
    if (selectId !== undefined) {
      selectMaterial(selectId)
      return
    }
    const materials = snapshot.materials ?? []
    if (currentId !== null && materials.some((item) => item?.id === currentId)) {
      selectMaterial(currentId)
    } else if (materials.length > 0) {
      selectMaterial(materials[0].id)
    } else {
      currentId = null
      draft = blankMaterialDraft()
      dirty = false
      renderForm()
    }
  }

  /**
   * 文档被外部改动（AI 工具 / 脚本 / 另一个窗口）后刷新左侧列表。
   *
   * 有未保存草稿时**只换列表**、不碰右侧表单：AI 新建材料不该把用户正在输入的
   * E/ν 覆盖掉。没有草稿时才走完整 `reload()`（按 id 保持当前选择，当前项被
   * 删除则回落到第一条）。
   */
  async function reloadListOnly() {
    let result
    try {
      result = await source.definitions()
    } catch (error) {
      result = { ok: false, error: { code: 'read-failed', message: messageOf(error) } }
    }
    if (closed || saving) return
    if (!result?.ok) return
    snapshot = result.definitions
    renderList()
    updateUsage()
  }

  async function save(closeAfter) {
    if (saving) return false
    const validation = currentValidation()
    paintFieldErrors(fields, validation.errors)
    if (validation.errors.length > 0) {
      fieldsError.textContent = validation.errors[0].message
      setSubmitEnabled(frame, false)
      return false
    }
    saving = true
    frame.footerError.textContent = ''
    refresh()
    const payload = {
      action: currentId === null ? 'create' : 'update',
      ...(currentId === null ? {} : { id: currentId }),
      material: validation.values,
    }
    let result
    try {
      result = await source.saveMaterial(payload)
    } catch (error) {
      result = { ok: false, error: { code: 'save-failed', message: messageOf(error), field: 'material' } }
    }
    saving = false
    if (!result?.ok) {
      // 服务端错误（重名 / 文档未打开 / 被引用…）：footer 原样显示，窗口不关。
      frame.footerError.textContent = result?.error?.message ?? '保存失败，但服务端没有给出原因。'
      refresh()
      return false
    }
    currentId = result.id
    dirty = false
    await reload(result.id)
    frame.footerError.textContent = ''
    api.setStatus?.(`已保存材料 ${draft.name || `#${result.id}`}（Ctrl+Z 撤销）`)
    if (closeAfter) frame.handle.close()
    return true
  }

  async function removeCurrent() {
    if (currentId === null || saving) return
    const name = draft.name || `#${currentId}`
    if (
      frame.confirm !== undefined &&
      (await frame.confirm(`确定删除材料「${name}」？`, {
        title: '删除材料',
        detail: '被截面引用时服务端会拒绝并说明引用位置；可以用撤销恢复。',
        confirmLabel: '删除',
        tone: 'danger',
      })) !== true
    ) {
      return
    }
    saving = true
    refresh()
    frame.footerError.textContent = ''
    let result
    try {
      result = await source.saveMaterial({ action: 'delete', id: currentId })
    } catch (error) {
      result = { ok: false, error: { code: 'delete-failed', message: messageOf(error), field: 'id' } }
    }
    saving = false
    if (!result?.ok) {
      // 被引用不能删：错误里带引用数；窗口保持打开，用户能先改引用。
      frame.footerError.textContent = result?.error?.message ?? '删除失败，但服务端没有给出原因。'
      refresh()
      return
    }
    dirty = false
    currentId = null
    await reload()
    api.setStatus?.(`已删除材料 ${name}（Ctrl+Z 撤销）`)
  }

  /**
   * `[从库导入…]`：先列材料库条目，选中后调 `source.importDefinition`
   * （服务端 importMaterial）。
   *
   * 为什么先读清单再导入、而不是直接 import：库条目有多个来源（国标混凝土、
   * 钢材…），用户必须先看到"要导入的是哪一条"；预选第一条只省一次点击，
   * 不替用户做决定。
   */
  async function openLibraryPicker() {
    if (saving) return
    importArea.replaceChildren()
    frame.footerError.textContent = ''
    if (typeof source.importDefinition !== 'function' || typeof source.libraries !== 'function') {
      frame.footerError.textContent =
        '当前宿主没有提供库接口（缺 libraries / importDefinition），无法从库导入。'
      return
    }
    const libraries = await source.libraries()
    if (!libraries?.ok) {
      frame.footerError.textContent = libraries?.error?.message ?? '读取库清单失败。'
      return
    }
    const choices = libraryChoices(libraries.libraries, 'material')
    if (choices.length === 0) {
      api.notify?.(
        '当前 profile 没有装配可用的材料库插件（如 @building-in-one/bio-plugin-library-cn），' +
          '所以「从库导入」没有条目可选。',
        'info',
      )
      return
    }
    const picker = kit.select({
      className: 'defs-library-material',
      options: choices,
      value: choices[0].value,
    })
    const confirmImport = kit.button({
      label: '导入',
      className: 'defs-import-confirm-material',
      size: 'sm',
      variant: 'primary',
      onClick: () => {
        void runImport(parseLibraryChoice(picker.value))
      },
    })
    const cancelImport = kit.button({
      label: t('dialog.cancel'),
      className: 'defs-import-cancel-material',
      size: 'sm',
      variant: 'secondary',
      onClick: () => importArea.replaceChildren(),
    })
    const row = kit.element('div', 'defs-import-row-material')
    row.append(picker.element, confirmImport.element, cancelImport.element)
    importArea.append(row)
  }

  async function runImport(choice) {
    if (choice === undefined || saving) return
    saving = true
    refresh()
    frame.footerError.textContent = ''
    let result
    try {
      result = await source.importDefinition({ kind: 'material', ...choice })
    } catch (error) {
      result = { ok: false, error: { code: 'import-failed', message: messageOf(error), field: 'libraryId' } }
    }
    saving = false
    if (!result?.ok) {
      frame.footerError.textContent = result?.error?.message ?? '导入失败，但服务端没有给出原因。'
      refresh()
      return
    }
    importArea.replaceChildren()
    await reload(result.id)
    api.setStatus?.(`已从库导入材料 #${result.id}（Ctrl+Z 撤销）`)
  }

  /* ── 初始化 ───────────────────────────────────────────── */

  // AI 工具 / 脚本写同一份文档后必须让列表跟上：这是"树里有、对话框里没有"
  // 的根因。有未保存草稿时只刷新列表（`reloadListOnly`），不动右侧输入。
  disposeDocumentChanged = onDocumentChanged(source, () => {
    if (closed || saving) return
    void (dirty ? reloadListOnly() : reload())
  })

  renderForm()
  frame.listNode.append(kit.note('defs-list-loading', '正在读取定义…', 'muted'))
  void (async () => {
    try {
      await reload()
      // 「材料库…」命令要求**直接落到**从库导入：先读定义清单（对话框骨架已经
      // 画出来），再自动展开库选择行。读失败时只留错误，不再叠一个空的导入区。
      if (options.openLibrary === true && !closed) await openLibraryPicker()
    } catch (error) {
      frame.footerError.textContent = `读取定义失败：${messageOf(error)}`
    }
  })()

  return frame.handle
}

/* ─────────────────────────── 截面对话框 ─────────────────────────── */

/**
 * 截面形状的来源：**浏览器默认**从服务端下发的 `bio-struct-analysis` 构建产物里
 * 取内置注册表。
 *
 * 为什么不在前端重写公式：参数表与 `compute()` 是与派生层、库校验共用的唯一
 * 来源；复制一份就会漂移（预览 0.16、实际算 0.14，用户无从判断哪个是真的）。
 *
 * 该函数只返回 `list()` 的结果（纯数据 + 纯函数），并缓存 promise：同一页面
 * 打开两次对话框不会重复下载/求值。
 */
let browserShapesPromise = null
export function loadSectionShapesFromVendor(specifier = '/vendor/bio-struct-analysis/index.js') {
  if (browserShapesPromise === null) {
    browserShapesPromise = import(specifier)
      .then((module) => {
        if (typeof module.createBuiltinSectionShapeRegistry !== 'function') {
          throw new Error(
            '下发的 bio-struct-analysis 构建产物没有 createBuiltinSectionShapeRegistry：' +
              '请确认 pnpm run build 之后重启演示服务。',
          )
        }
        return module.createBuiltinSectionShapeRegistry().list()
      })
      .catch((error) => {
        // 失败不缓存：下次点「截面…」应该重试，而不是永远拿到同一个拒绝值。
        browserShapesPromise = null
        throw error
      })
  }
  return browserShapesPromise
}

/** 解析 `options.shapes`：数组 / 注册表 / 返回数组或 Promise 的函数。 */
async function resolveShapes(input) {
  let value = input
  if (typeof value === 'function') value = await value()
  return editableShapes(value)
}

/**
 * 打开截面定义对话框。
 *
 * @param {object} api 客户端插件 facade
 * @param {{
 *   source?: object,
 *   shapes?: object[] | { list(): object[] } | (() => object[] | Promise<object[]>),
 *   confirm?: (message: string) => boolean,
 *   openLibrary?: boolean,
 *   category?: 'frame' | 'surface',
 * }} [options] `category` 决定这是框架截面窗口还是面截面窗口（缺省框架）；
 *   `openLibrary: true` 时打开后直接展开「从库导入」
 * @returns {object | undefined} 平台对话框句柄；宿主不支持编辑时返回 undefined
 */
export function openSectionDialog(api, options = {}) {
  if (!canOpenDialog(api)) {
    throw new Error('openSectionDialog 需要对话框能力（api.openDialogShell / api.openDialog）：请在客户端插件 facade 上转发平台对话框能力。')
  }
  const source = resolveSource(api, options)
  if (source === undefined || typeof source.definitions !== 'function' || typeof source.saveSection !== 'function') {
    api.notify?.(
      '截面定义：结构工作台数据源没有定义编辑能力（缺 definitions / saveSection）。' +
        '请确认宿主已升级 /api/struct/definitions，并给 api.structWorkbench 接上定义命令客户端。',
      'error',
    )
    return undefined
  }

  // 类别由入口决定，窗口内不再切换：框架截面只有形状尺寸、面截面只有厚度，
  // 两种口径混在同一张表单里正是"改错类别要到求解才失败"的根源（ADR-0045）。
  const category = options.category === 'surface' ? 'surface' : 'frame'
  const surfaceMode = category === 'surface'
  const collectionKey = surfaceMode ? 'surfaceSections' : 'frameSections'
  const usageKind = surfaceMode ? 'surface-section' : 'frame-section'
  let snapshot = null
  let shapes = null
  let shapesError = null
  let currentId = null
  let draft = blankSectionDraft([], category)
  let dirty = false
  let saving = false
  let closed = false
  /** 文档变更订阅解除函数；`onClose` 里调用。 */
  let disposeDocumentChanged = () => {}

  const frame = createDialogFrame(api, {
    id: surfaceMode ? DEFINITIONS_DIALOG_IDS.surfaceSection : DEFINITIONS_DIALOG_IDS.frameSection,
    title: t(surfaceMode ? 'workbench.definitions.surface-section-title' : 'workbench.definitions.frame-section-title'),
    ...SECTION_DIALOG_SIZE,
    listTitle: t(surfaceMode ? 'workbench.definitions.surface-section' : 'workbench.definitions.frame-section'),
    newLabel: '+ 新建',
    confirm: options.confirm,
    isDirty: () => dirty && !closed,
    onClose: () => {
      closed = true
      disposeDocumentChanged()
      disposeDocumentChanged = () => {}
    },
    onNew: async () => {
      if (!(await confirmDiscard())) return
      currentId = null
      draft = blankSectionDraft(shapes, category)
      dirty = false
      renderForm()
      renderList()
    },
    onCopy: async () => {
      if (!(await confirmDiscard())) return
      currentId = null
      draft = copySectionDraft(draft)
      dirty = true
      renderForm()
      renderList()
    },
    onDelete: () => {
      void removeCurrent()
    },
  })
  const kit = frame.kit
  const doc = frame.doc
  ensureDefinitionsLayoutStyles(api, doc)

  /* ── 字段 ─────────────────────────────────────────────── */

  const nameInput = kit.text({
    className: 'defs-name',
    // 占位示例必须与**当前类别**一致：面截面没有 400×400 / HW300×300 这种尺寸，
    // 之前两种窗口共用同一句占位，面截面用户看到的是框架示例（误导）。
    // 面截面填厚度后会自动生成名字（`面 <t>`），这里只给一个短示例。
    placeholder: surfaceMode ? '如 板 120' : '如 400×400 / HW300×300',
    width: SECTION_NAME_WIDTH,
  })
  const shapeControl = kit.select({ className: 'defs-shape', width: SECTION_SHAPE_WIDTH })
  const shapeSelect = shapeControl.element
  const materialNote = kit.note(
    'defs-material',
    '材料由构件引用决定：本截面本身不绑定材料。',
    'muted',
  )
  const paramsHost = kit.element('div', 'defs-params')
  const paramsError = kit.note('defs-params-error', '', 'error')

  // 面截面的**唯一**可编辑参数：厚度（界面 mm、草稿/文档 m）。单独一块而不是
  // 复用形状参数行——形状参数表里没有 thickness，硬塞进去会让"参数行完全由
  // SectionShapeSpec.params 生成"这条不变量失效。
  const surfaceThicknessInput = kit.number({
    className: 'defs-surface-thickness',
    width: SECTION_NUMBER_WIDTH,
  })
  surfaceThicknessInput.native.step = 'any'
  // 「壳只用厚度」的解释（膜刚度/弯曲刚度公式、材料在哪选）属于"想了解再
  // 展开"的补充；常显的是单位 mm 与校验错误。原文案整段 40+ 字，常显会把
  // 参数行撑成三行高。
  const surfaceThicknessField = kit.field({
    label: '厚度 t',
    control: surfaceThicknessInput,
    unit: 'mm',
    help: '壳只用厚度：膜刚度 E·t、弯曲刚度 E·t³/(12(1−ν²))。材料在构件上选，不在截面里。',
    row: true,
    labelWidth: SECTION_LABEL_WIDTH,
  }).element
  const surfaceThicknessCard = kit.card({
    title: '厚度（面截面只用厚度，mm 输入）',
    className: 'defs-group defs-group-surface',
  })
  surfaceThicknessCard.body.append(surfaceThicknessField)

  // 形状预览：参数行的直接下游，跟着同一次 refresh() 刷新（不新增第二套订阅）。
  // 轮廓几何来自纯模块 `section-outline.js`，数值特性仍来自 compute()。
  const outlineBox = kit.element('div', 'defs-outline')
  const outlineTitle = kit.element(
    'div',
    'defs-outline-title',
    t('workbench.section.preview-title'),
  )
  const outlineBody = kit.element('div', 'defs-outline-body')
  outlineBox.append(outlineTitle, outlineBody)

  const previewBox = kit.element('div', 'defs-preview')
  const previewTitle = kit.element('div', 'defs-preview-title', '特性预览（compute() 实时计算）')
  const previewBody = kit.element('div', 'defs-preview-body')
  const previewError = kit.element('div', 'defs-preview-error')
  previewError.hidden = true
  previewBox.append(previewTitle, previewBody, previewError)

  const importButton = kit.button({
    label: '从库导入…',
    className: 'defs-import',
    size: 'sm',
    variant: 'secondary',
    onClick: () => {
      void openLibraryPicker()
    },
  })
  const importArea = kit.element('div', 'defs-import-area')
  const usageText = kit.note('defs-usage', '')

  const nameField = kit.field({
    label: '名称',
    control: nameInput,
    row: true,
    labelWidth: SECTION_LABEL_WIDTH,
  })
  const shapeField = kit.field({
    label: '形状',
    control: shapeControl,
    row: true,
    labelWidth: SECTION_LABEL_WIDTH,
  })
  const paramsCard = kit.card({ title: '参数', className: 'defs-group defs-params-card' })
  // 输入按米、预览里的 b/h 标注按毫米：两者都不改，但必须把口径说清楚，
  // 否则用户会把 400（mm）填进 0.4（m）的框里。
  paramsCard.body.append(
    kit.note('defs-params-unit', '输入单位：m；预览中的尺寸标注为 mm。'),
    paramsHost,
    paramsError,
  )
  const previewCard = kit.card({ title: '特性', className: 'defs-group' })
  previewCard.body.append(outlineBox, previewBox)

  // 左栏 = 尺寸 / 参数等主要输入；右栏 = 「特性」预览卡（面截面时是厚度预览）。
  // DOM 顺序即 Tab 顺序：先填名字与参数（形状 → 参数行），再从库导入；
  // 预览卡没有可聚焦控件，放右栏不会把焦点拉走。
  const formColumns = kit.element('div', 'defs-form-columns')
  const formMain = kit.element('div', 'defs-form-main')
  const formAside = kit.element('div', 'defs-form-aside')
  formAside.append(previewCard.element)
  formMain.append(
    nameField.element,
    shapeField.element,
    materialNote,
    paramsCard.element,
    surfaceThicknessCard.element,
    importButton.element,
    importArea,
    usageText,
  )
  formColumns.append(formMain, formAside)
  frame.formPane.append(formColumns)

  /** 参数输入框：`key → 控件句柄`（红框定位 & 读值）。 */
  let paramInputs = new Map()
  let paramSpec = null
  let unsupported = null

  /* ── 交互 ─────────────────────────────────────────────── */

  async function confirmDiscard() {
    if (!dirty) return true
    if (frame.confirm === undefined) return true
    return (
      (await frame.confirm('修改尚未应用，确定丢弃？', {
        title: '未应用的修改',
        detail: '继续会丢弃当前表单里的改动。',
        confirmLabel: '丢弃修改',
        tone: 'danger',
      })) === true
    )
  }

  /** 当前窗口是不是面截面（由入口决定，窗口内不可切换）。 */
  function isSurfaceMode() {
    return surfaceMode
  }

  /** 名称是不是"自动名" `面 200`（生成器 / 对话框自动生成的那种）。 */
  function isAutoSurfaceName(value) {
    return typeof value === 'string' && /^面\s*\d+(?:\.\d+)?$/.test(value.trim())
  }

  /**
   * 面截面形态下把草稿里的厚度（米）同步到输入框（mm）。
   *
   * 只在值不同时写：每次 refresh() 都重设 input.value 会把光标推到末尾，
   * 用户连续输入时手感会断。
   */
  function syncSurfaceThicknessInput() {
    const text = surfaceThicknessMmText(draft)
    if (surfaceThicknessInput.value !== text) surfaceThicknessInput.setValue(text)
  }

  nameInput.native.addEventListener('input', () => {
    draft.name = nameInput.value
    dirty = true
    refresh()
  })
  surfaceThicknessInput.native.addEventListener('input', () => {
    // 界面输入 mm，草稿存米（文档层一律 SI）。0 / 负数也照原样存下来，让校验
    // 报"必须为正"——都折成空串会让"填了 0"看起来像"没填"。
    const mm = parseNumberText(surfaceThicknessInput.value)
    draft.params.thickness = Number.isFinite(mm) ? String(mm / 1000) : ''
    dirty = true
    const auto = surfaceSectionAutoName(mm)
    // 名称默认 `面 <t mm>`：空名或**自动名**（`面 200`）随厚度走，用户自己起的
    // 名字不动。对已有的自动名截面，改厚度时同步改名，避免出现"面 150"却
    // 实际 t=250 的自相矛盾定义（真正需要独立语义时用户会改成自定义名）。
    if (auto !== '' && (draft.name.trim() === '' || isAutoSurfaceName(draft.name))) {
      draft.name = auto
      nameInput.setValue(auto)
    }
    refresh()
  })
  shapeSelect.addEventListener('change', () => {
    draft.shape = shapeSelect.value
    paramSpec = findShapeSpec(shapes, draft.shape)
    draft.params = reshapeDraftParams(draft, paramSpec)
    dirty = true
    // 形状切换要重建参数行；保留同名参数值在 reshapeDraftParams 里完成。
    renderParams()
    refresh()
  })

  frame.cancelButton.addEventListener('click', () => {
    frame.handle.close()
  })
  frame.applyButton.addEventListener('click', () => {
    void save(false)
  })
  frame.confirmButton.addEventListener('click', () => {
    void save(true)
  })

  function currentValidation() {
    return validateSectionDraft(draft, {
      shapes: shapes ?? [],
      ...(snapshot === null
        ? {}
        : { sections: Array.isArray(snapshot[collectionKey]) ? snapshot[collectionKey] : [] }),
      ...(currentId === null ? {} : { selfId: currentId }),
    })
  }

  function refresh() {
    const validation = currentValidation()
    const elements = new Map([
      ['name', nameInput],
      ['shape', shapeControl],
      // 面截面厚度的错误字段是 `params.thickness`：映射到它自己的输入框。
      ['params.thickness', surfaceThicknessInput],
    ])
    for (const [key, input] of paramInputs) elements.set(`params.${key}`, input)
    paintFieldErrors(elements, validation.errors)
    paramsError.textContent =
      validation.errors.find((error) => String(error.field).startsWith('params'))?.message ?? ''
    setSubmitEnabled(frame, !saving && unsupported === null && validation.errors.length === 0)
    frame.setApplyLabel(saving ? t('workbench.dialog.saving') : t('dialog.apply'))
    frame.setConfirmLabel(saving ? t('workbench.dialog.saving') : t('dialog.ok'))
    frame.copyButton.disabled = saving
    frame.deleteButton.disabled = saving || currentId === null
    importButton.setDisabled(saving || unsupported !== null)
    shapeSelect.disabled = saving || unsupported !== null
    surfaceThicknessInput.setDisabled(saving)
    frame.handle.setTitleSuffix(dirty ? frame.dirtyMark : null)
    renderPreview(validation.preview)
    updateUsage()
  }

  /**
   * 画形状轮廓预览。
   *
   * 与特性预览共用 `refresh()` → 本函数这条刷新路径（没有第二套 input 订阅）：
   * 参数行的每次 input 都触发 refresh()，所以轮廓随输入实时重画。
   *
   * 为什么坐标映射放在这里而不是纯模块：纯模块给的是**米**（形心在原点），
   * 预览要把它塞进固定像素 viewBox；缩放/翻转 y 是绘制细节，与几何无关。
   */
  function renderOutline() {
    outlineTitle.textContent = t('workbench.section.preview-title')
    outlineBody.replaceChildren()
    const placeholder = () => {
      outlineBody.append(
        kit.element('div', 'defs-outline-placeholder', t('workbench.section.preview-placeholder')),
      )
    }
    // `findShapeSpec` 查不到返回 undefined（查询不是断言）；注册表不可用时
    // 也会走到这里，必须安静显示占位而不是 TypeError。
    if (unsupported !== null || paramSpec === null || paramSpec === undefined) {
      placeholder()
      return
    }
    // 参数行是字符串：空串 = 没填。必填缺参或填了非数 → 占位（校验区另有红框）。
    const numeric = {}
    for (const [key, meta] of Object.entries(paramSpec.params ?? {})) {
      const raw = typeof draft.params?.[key] === 'string' ? draft.params[key] : ''
      if (raw.trim() === '') {
        if (meta.required === true) {
          placeholder()
          return
        }
        continue
      }
      const value = parseNumberText(raw)
      if (!Number.isFinite(value)) {
        placeholder()
        return
      }
      numeric[key] = value
    }
    const outline = sectionOutline(paramSpec.kind, numeric)
    if (outline === null) {
      placeholder()
      return
    }

    let minX = Number.POSITIVE_INFINITY
    let maxX = Number.NEGATIVE_INFINITY
    let minY = Number.POSITIVE_INFINITY
    let maxY = Number.NEGATIVE_INFINITY
    for (const contour of outline.contours) {
      for (const [x, y] of contour) {
        if (x < minX) minX = x
        if (x > maxX) maxX = x
        if (y < minY) minY = y
        if (y > maxY) maxY = y
      }
    }
    const usableWidth = OUTLINE_VIEW.width - 2 * OUTLINE_VIEW.padding
    const usableHeight = OUTLINE_VIEW.height - 2 * OUTLINE_VIEW.padding
    const scale = Math.min(usableWidth / outline.width, usableHeight / outline.height)
    const centerX = (minX + maxX) / 2
    const centerY = (minY + maxY) / 2
    const toX = (x) => OUTLINE_VIEW.width / 2 + (x - centerX) * scale
    const toY = (y) => OUTLINE_VIEW.height / 2 - (y - centerY) * scale

    // 颜色/描边/字体全走 `.defs-outline-*` 类（DIALOG_FORM_STYLES 里的 token），
    // SVG 只保留几何属性：不写 `style`，也不写裸色值。
    const svg = svgElement(doc, 'svg', {
      viewBox: `0 0 ${OUTLINE_VIEW.width} ${OUTLINE_VIEW.height}`,
      width: '100%',
      height: '100%',
      preserveAspectRatio: 'xMidYMid meet',
      'data-role': 'section-outline',
      class: 'defs-outline-svg',
    })

    // 轮廓：所有 contour 放进同一条 path，evenodd 让 ring/box 的内轮廓成为空腔。
    const pathData = outline.contours
      .map(
        (contour) =>
          contour
            .map(([x, y], index) => `${index === 0 ? 'M' : 'L'}${toX(x).toFixed(2)} ${toY(y).toFixed(2)}`)
            .join(' ') + ' Z',
      )
      .join(' ')
    const path = svgElement(doc, 'path', {
      d: pathData,
      'data-role': 'outline-path',
      class: 'defs-outline-shape',
    })
    path.setAttribute('fill-rule', 'evenodd')
    svg.append(path)

    // 形心轴 u/v（虚线）：轮廓已把形心平移到原点，所以两条线都过原点。
    const axisStyle = {
      class: 'defs-outline-axis',
      'data-role': 'centroid-axis',
    }
    const uAxis = svgElement(doc, 'line', {
      x1: toX(minX),
      y1: toY(0),
      x2: toX(maxX),
      y2: toY(0),
      ...axisStyle,
    })
    const vAxis = svgElement(doc, 'line', {
      x1: toX(0),
      y1: toY(minY),
      x2: toX(0),
      y2: toY(maxY),
      ...axisStyle,
    })
    svg.append(uAxis, vAxis)
    const axisLabelStyle = {
      class: 'defs-outline-axis-label',
      'data-role': 'axis-label',
    }
    const uLabel = svgElement(doc, 'text', { x: toX(maxX) + 2, y: toY(0) + 3, ...axisLabelStyle })
    uLabel.textContent = 'u'
    const vLabel = svgElement(doc, 'text', { x: toX(0) + 3, y: toY(maxY) - 2, ...axisLabelStyle })
    vLabel.textContent = 'v'
    svg.append(uLabel, vLabel)

    // 尺寸标注：细线 + 刻度 + 数字（mm）。单位符号 mm 不翻译；数值格式化复用 units.js。
    const dimensions = outlineDimensionSpecs(paramSpec.kind, numeric)
    if (dimensions !== null) {
      const lineStyle = {
        class: 'defs-outline-dimension',
        'data-role': 'dimension-line',
      }
      const textStyle = {
        class: 'defs-outline-dimension-label',
        'data-role': 'dimension-label',
      }
      const widthSpec = dimensions.width
      const onTop = widthSpec.edge === 'top'
      const widthY = onTop ? toY(maxY) - 16 : toY(minY) + 16
      const widthX1 = toX(widthSpec.from ?? minX)
      const widthX2 = toX(widthSpec.to ?? maxX)
      const widthLine = svgElement(doc, 'line', {
        x1: widthX1,
        y1: widthY,
        x2: widthX2,
        y2: widthY,
        ...lineStyle,
      })
      const widthTick1 = svgElement(doc, 'line', {
        x1: widthX1,
        y1: widthY - 3,
        x2: widthX1,
        y2: widthY + 3,
        ...lineStyle,
      })
      const widthTick2 = svgElement(doc, 'line', {
        x1: widthX2,
        y1: widthY - 3,
        x2: widthX2,
        y2: widthY + 3,
        ...lineStyle,
      })
      const widthText = svgElement(doc, 'text', {
        x: (widthX1 + widthX2) / 2,
        y: onTop ? widthY - 4 : widthY + 11,
        'text-anchor': 'middle',
        ...textStyle,
      })
      widthText.textContent = `${widthSpec.symbol} = ${formatNumber(widthSpec.value * 1000)} mm`

      const heightSpec = dimensions.height
      const heightX = toX(minX) - 16
      const heightLine = svgElement(doc, 'line', {
        x1: heightX,
        y1: toY(minY),
        x2: heightX,
        y2: toY(maxY),
        ...lineStyle,
      })
      const heightTick1 = svgElement(doc, 'line', {
        x1: heightX - 3,
        y1: toY(minY),
        x2: heightX + 3,
        y2: toY(minY),
        ...lineStyle,
      })
      const heightTick2 = svgElement(doc, 'line', {
        x1: heightX - 3,
        y1: toY(maxY),
        x2: heightX + 3,
        y2: toY(maxY),
        ...lineStyle,
      })
      const heightText = svgElement(doc, 'text', {
        x: heightX - 4,
        y: (toY(minY) + toY(maxY)) / 2,
        'text-anchor': 'middle',
        ...textStyle,
      })
      heightText.setAttribute(
        'transform',
        `rotate(-90 ${heightX - 4} ${(toY(minY) + toY(maxY)) / 2})`,
      )
      heightText.textContent = `${heightSpec.symbol} = ${formatNumber(heightSpec.value * 1000)} mm`
      svg.append(
        widthLine,
        widthTick1,
        widthTick2,
        widthText,
        heightLine,
        heightTick1,
        heightTick2,
        heightText,
      )
    }

    outlineBody.append(svg)
  }

  function renderPreview(preview) {
    // 面截面没有形状轮廓、也不算 A/Iu/Iv/J：预览区只显示厚度。
    // 隐藏必须走 `.bio-form-hidden`（`display:none !important`）——`.defs-outline`
    // 自身是 display:flex，单设 `hidden` 会被作者样式覆盖、留下上一版矩形轮廓。
    const surface = isSurfaceMode()
    setFormSectionVisible(outlineBox, !surface)
    previewTitle.textContent = surface
      ? '厚度（面截面只用厚度）'
      : '特性预览（compute() 实时计算）'
    if (!surface) renderOutline()
    previewBody.replaceChildren()
    previewError.hidden = true
    previewError.textContent = ''
    if (preview?.ok === true) {
      for (const row of preview.rows) {
        const item = kit.element('span', 'defs-preview-row')
        item.textContent = `${row.label} ${row.text} ${row.unit}`
        item.title = `${row.label}（${row.unit}）`
        item.dataset['key'] = row.key
        previewBody.append(item)
      }
      return
    }
    // 预览失败（参数非法 / compute 抛错）：红字写在预览区**内部**，
    // 不弹全局错误——用户正在填这一格，错误应该出现在他看的地方。
    previewError.hidden = false
    previewError.textContent = preview?.message ?? '参数不完整，无法计算截面特性。'
  }

  function renderParams() {
    paramsHost.replaceChildren()
    paramInputs = new Map()
    if (isSurfaceMode()) {
      // 面截面不渲染形状参数行（它们不参与计算，渲染出来只会让人以为要填）。
      syncSurfaceThicknessInput()
      return
    }
    if (unsupported !== null) {
      paramsHost.append(kit.note('defs-params-unavailable', unsupported, 'error'))
      return
    }
    if (paramSpec === null || paramSpec === undefined) return
    for (const row of paramRows(paramSpec, draft.params)) {
      const input = kit.number({
        className: `defs-param defs-param-${row.key}`,
        value: row.value,
        width: SECTION_NUMBER_WIDTH,
      })
      input.native.step = 'any'
      input.native.dataset['param'] = row.key
      input.native.addEventListener('input', () => {
        draft.params[row.key] = input.value
        dirty = true
        refresh()
      })
      paramInputs.set(row.key, input)
      const label = `${row.label}${row.required ? '' : '（可选）'}`
      paramsHost.append(
        kit.field({
          label,
          control: input,
          unit: row.unit,
          // 参数的几何解释（"h 方向"、"含上下翼缘"…）是补充说明；必须常显的
          // 只有单位与校验错误，因此从 hint 迁到 help，参数列表才不会每行
          // 都多出一行同样长度的灰字。
          help: row.description,
          row: true,
          labelWidth: SECTION_LABEL_WIDTH,
        }).element,
      )
    }
  }

  function updateUsage() {
    updateMaterialNote()
    if (snapshot === null) {
      usageText.textContent = ''
      return
    }
    if (currentId === null) {
      usageText.textContent = draft.name.trim() === '' ? '' : '新定义：保存后才会被构件引用。'
      return
    }
    usageText.textContent = `被 ${usageCount(snapshot.usage, usageKind, currentId)} 根构件引用。`
  }

  /** 材料由构件引用决定；这里只**读**当前文档来展示，不改任何东西。 */
  function updateMaterialNote() {
    const base = '材料由构件引用决定：本截面本身不绑定材料。'
    if (currentId === null) {
      materialNote.textContent = base
      return
    }
    let document = null
    try {
      document = typeof source.document === 'function' ? source.document() : null
    } catch {
      document = null
    }
    const members = Array.isArray(document?.members) ? document.members : []
    const used = new Set()
    for (const member of members) {
      if (member?.sectionId !== currentId) continue
      const material = Array.isArray(document?.materials)
        ? document.materials.find((item) => item?.id === member?.materialId)
        : undefined
      used.add(typeof material?.name === 'string' ? material.name : `#${String(member?.materialId ?? '?')}`)
    }
    materialNote.textContent =
      used.size === 0 ? `${base}（暂无构件使用）` : `${base}（当前使用：${[...used].join('、')}）`
  }

  function renderShapeSelect() {
    shapeSelect.replaceChildren()
    const choices = shapeChoices(shapes)
    if (unsupported !== null) {
      // 已存在的形状不在可编辑列表（polygon / composite）：保留一个提示项，
      // 而不是让下拉显示成空、看起来像"没有形状"。
      const option = kit.element('option', '', `${draft.shape}（不能在此编辑）`)
      option.value = draft.shape
      option.selected = true
      shapeSelect.append(option)
      shapeSelect.disabled = true
      return
    }
    for (const choice of choices) {
      const option = kit.element('option', '', choice.label)
      option.value = choice.value
      if (choice.value === draft.shape) option.selected = true
      shapeSelect.append(option)
    }
    shapeSelect.value = draft.shape
    shapeSelect.disabled = saving
  }

  function detectUnsupported() {
    // 面截面不按形状算特性：形状固定 rect，注册表不可用也不影响保存。
    if (isSurfaceMode()) {
      unsupported = null
      return
    }
    if (draft.shape === '') {
      unsupported = null
      return
    }
    const spec = findShapeSpec(shapes, draft.shape)
    if (spec === undefined) {
      unsupported =
        draft.shape === 'polygon' || draft.shape === 'composite'
          ? `截面形状「${draft.shape}」需要轮廓/分区数据，不能在本对话框里编辑；` +
            '请用文档层接口修改，或新建一个单材料形状的截面。'
          : `截面形状「${draft.shape}」没有可用的参数表。`
      return
    }
    // polygon / composite 的 spec 在完整注册表里存在，但 editableShapes 会过滤掉；
    // 已经存在的定义仍可能用它们，因此这里显式判断。
    unsupported = null
    if (shapeChoices(shapes).every((choice) => choice.value !== spec.kind)) {
      unsupported =
        spec.kind === 'polygon' || spec.kind === 'composite'
          ? `截面形状「${spec.label ?? spec.kind}」需要轮廓/分区数据，不能在本对话框里编辑。`
          : `截面形状「${spec.label ?? spec.kind}」不在可用形状列表里。`
    }
  }

  /** 面截面 / 框架截面两种形态的可见性（同一套 DOM，只切显示）。 */
  function renderKindState() {
    const surface = isSurfaceMode()
    setFormSectionVisible(shapeField.element, !surface)
    setFormSectionVisible(paramsCard.element, !surface)
    setFormSectionVisible(surfaceThicknessCard.element, surface)
    if (surface) syncSurfaceThicknessInput()
  }

  function renderForm() {
    nameInput.setValue(draft.name)
    paramSpec = isSurfaceMode() ? null : findShapeSpec(shapes, draft.shape)
    detectUnsupported()
    renderKindState()
    renderShapeSelect()
    renderParams()
    refresh()
  }

  function renderList() {
    const sections =
      snapshot === null
        ? []
        : Array.isArray(snapshot[collectionKey])
          ? snapshot[collectionKey]
          : []
    renderDefinitionList(frame, sections, snapshot?.usage, usageKind, currentId, async (id) => {
      if (id === currentId) return
      if (!(await confirmDiscard())) return
      selectSection(id)
    })
  }

  function selectSection(id) {
    const sections =
      snapshot === null
        ? []
        : Array.isArray(snapshot[collectionKey])
          ? snapshot[collectionKey]
          : []
    const section = sections.find((item) => item?.id === id)
    if (section === undefined) return
    currentId = section.id
    draft = sectionDraftOf(section, category)
    dirty = false
    renderForm()
    renderList()
  }

  async function reload(selectId) {
    const result = await source.definitions()
    if (closed) return
    if (!result?.ok) {
      frame.listNode.replaceChildren(
        kit.note('defs-list-error', `读取定义失败：${result?.error?.message ?? '未知原因'}`, 'error'),
      )
      return
    }
    snapshot = result.definitions
    renderList()
    if (selectId !== undefined) {
      selectSection(selectId)
      return
    }
    const sections = Array.isArray(snapshot?.[collectionKey]) ? snapshot[collectionKey] : []
    if (currentId !== null && sections.some((item) => item?.id === currentId)) {
      selectSection(currentId)
    } else if (sections.length > 0) {
      selectSection(sections[0].id)
    } else {
      currentId = null
      draft = blankSectionDraft(shapes, category)
      dirty = false
      renderForm()
    }
  }

  /**
   * 外部写入后只刷新左侧列表（保留右侧未保存草稿）。
   *
   * 与材料对话框同一理由：AI 新建截面时，用户正在填的 b/h 不能被整份 `reload()`
   * 覆盖；列表必须立刻出现新定义，否则树里已经有、对话框里没有。
   */
  async function reloadListOnly() {
    let result
    try {
      result = await source.definitions()
    } catch (error) {
      result = { ok: false, error: { code: 'read-failed', message: messageOf(error) } }
    }
    if (closed || saving) return
    if (!result?.ok) return
    snapshot = result.definitions
    renderList()
  }

  /**
   * 保存请求体里的 `section`。
   *
   * 用途由**端点的类别**表达（`saveSection(payload, category)` 路由到
   * frame-section / surface-section 两个资源），请求体本身不再写 `kind`——
   * 编辑期间也不可能把一条定义从一类改成另一类（那要删一条、新建另一条）。
   */
  function sectionPayloadValues(values) {
    return values
  }

  async function save(closeAfter) {
    if (saving || unsupported !== null) return false
    const validation = currentValidation()
    if (validation.errors.length > 0) {
      refresh()
      return false
    }
    saving = true
    frame.footerError.textContent = ''
    refresh()
    const payload = {
      action: currentId === null ? 'create' : 'update',
      ...(currentId === null ? {} : { id: currentId }),
      section: sectionPayloadValues(validation.values),
    }
    let result
    try {
      result = await source.saveSection(payload, category)
    } catch (error) {
      result = { ok: false, error: { code: 'save-failed', message: messageOf(error), field: 'section' } }
    }
    saving = false
    if (!result?.ok) {
      frame.footerError.textContent = result?.error?.message ?? '保存失败，但服务端没有给出原因。'
      refresh()
      return false
    }
    currentId = result.id
    dirty = false
    await reload(result.id)
    frame.footerError.textContent = ''
    api.setStatus?.(`已保存截面 ${draft.name || `#${result.id}`}（Ctrl+Z 撤销）`)
    if (closeAfter) frame.handle.close()
    return true
  }

  async function removeCurrent() {
    if (currentId === null || saving) return
    const name = draft.name || `#${currentId}`
    if (
      frame.confirm !== undefined &&
      (await frame.confirm(`确定删除截面「${name}」？`, {
        title: '删除截面',
        detail: '被构件引用时服务端会拒绝并说明引用位置；可以用撤销恢复。',
        confirmLabel: '删除',
        tone: 'danger',
      })) !== true
    ) {
      return
    }
    saving = true
    refresh()
    frame.footerError.textContent = ''
    let result
    try {
      result = await source.saveSection({ action: 'delete', id: currentId }, category)
    } catch (error) {
      result = { ok: false, error: { code: 'delete-failed', message: messageOf(error), field: 'id' } }
    }
    saving = false
    if (!result?.ok) {
      frame.footerError.textContent = result?.error?.message ?? '删除失败，但服务端没有给出原因。'
      refresh()
      return
    }
    dirty = false
    currentId = null
    await reload()
    api.setStatus?.(`已删除截面 ${name}（Ctrl+Z 撤销）`)
  }

  /** `[从库导入…]`：先列库条目，选中后调 `source.importDefinition`（服务端 importSection）。 */
  async function openLibraryPicker() {
    if (saving) return
    importArea.replaceChildren()
    frame.footerError.textContent = ''
    if (typeof source.importDefinition !== 'function' || typeof source.libraries !== 'function') {
      frame.footerError.textContent =
        '当前宿主没有提供库接口（缺 libraries / importDefinition），无法从库导入。'
      return
    }
    const libraries = await source.libraries()
    if (!libraries?.ok) {
      frame.footerError.textContent = libraries?.error?.message ?? '读取库清单失败。'
      return
    }
    const choices = libraryChoices(libraries.libraries, 'section')
    if (choices.length === 0) {
      api.notify?.(
        '当前 profile 没有装配可用的截面库插件（如 @building-in-one/bio-plugin-library-cn），' +
          '所以「从库导入」没有条目可选。',
        'info',
      )
      return
    }
    const picker = kit.select({
      className: 'defs-library',
      options: choices,
      value: choices[0].value,
    })
    const confirmImport = kit.button({
      label: '导入',
      className: 'defs-import-confirm',
      size: 'sm',
      variant: 'primary',
      onClick: () => {
        void runImport(parseLibraryChoice(picker.value))
      },
    })
    const cancelImport = kit.button({
      label: t('dialog.cancel'),
      className: 'defs-import-cancel',
      size: 'sm',
      variant: 'secondary',
      onClick: () => importArea.replaceChildren(),
    })
    const row = kit.element('div', 'defs-import-row')
    row.append(picker.element, confirmImport.element, cancelImport.element)
    importArea.append(row)
  }

  async function runImport(choice) {
    if (choice === undefined || saving) return
    saving = true
    refresh()
    frame.footerError.textContent = ''
    let result
    try {
      result = await source.importDefinition({ kind: 'section', ...choice })
    } catch (error) {
      result = { ok: false, error: { code: 'import-failed', message: messageOf(error), field: 'libraryId' } }
    }
    saving = false
    if (!result?.ok) {
      frame.footerError.textContent = result?.error?.message ?? '导入失败，但服务端没有给出原因。'
      refresh()
      return
    }
    importArea.replaceChildren()
    await reload(result.id)
    api.setStatus?.(`已从库导入截面 #${result.id}（Ctrl+Z 撤销）`)
  }

  /* ── 初始化 ───────────────────────────────────────────── */

  nameInput.setValue(draft.name)
  renderShapeSelect()
  renderParams()
  refresh()
  frame.listNode.append(kit.note('defs-list-loading', '正在读取定义…', 'muted'))

  // 与材料对话框同一订阅：AI 工具新建截面后列表立刻出现；有未保存草稿时
  // 只换列表，不覆盖右侧参数。
  disposeDocumentChanged = onDocumentChanged(source, () => {
    if (closed || saving) return
    void (dirty ? reloadListOnly() : reload())
  })

  // 形状注册表可能来自动态 import（浏览器）或注入（测试）：先画骨架，再填。
  void (async () => {
    try {
      shapes = await resolveShapes(options.shapes ?? loadSectionShapesFromVendor)
      shapesError = null
    } catch (error) {
      shapes = []
      shapesError = messageOf(error)
    }
    if (closed) return
    if (shapesError !== null) {
      frame.footerError.textContent =
        `截面形状注册表不可用：${shapesError}` +
        '（请确认 pnpm run build 之后重启演示服务，或由宿主注入 shapes）'
    }
    // 类别由窗口决定：面截面窗口在形状注册表就绪后也必须保持面截面草稿，
    // 否则"空清单新建"会退回框架口径（缺 b/h → 无法保存）。
    draft = blankSectionDraft(shapes, category)
    renderForm()
    try {
      await reload()
      // 「截面库…」命令要求打开后**直接落到**从库导入（形状注册表就绪、定义
      // 清单已读，导入完成后的刷新路径才是完整的）。
      if (options.openLibrary === true && !closed) await openLibraryPicker()
    } catch (error) {
      frame.footerError.textContent = `读取定义失败：${messageOf(error)}`
    }
  })()

  return frame.handle
}

/* ─────────────────────────── 宿主数据源 ─────────────────────────── */

/**
 * 找到定义编辑用的数据源。
 *
 * 与工作台面板同一个约定：`api.structWorkbench`（宿主注入的只读快照 + 扩展命令）
 * 优先，其次 `api.structAnalysis`（同进程装配）。两者都缺时返回 undefined，
 * 由调用方给出"宿主未接线"的可操作提示，而不是假装能编辑。
 */
function resolveSource(api, options) {
  const candidates = [options.source, api.structWorkbench, api.structAnalysis]
  for (const candidate of candidates) {
    if (candidate === null || candidate === undefined) continue
    if (typeof candidate === 'object' || typeof candidate === 'function') return candidate
  }
  return undefined
}
