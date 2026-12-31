/**
 * **定义对话框**：材料 / 截面的编辑窗口（非模态，改完能立刻在画布上看到）。
 *
 * 三个入口共用一套骨架：左列表 + 右表单 + footer（应用 / 确定 / 取消）。
 *
 * | 对话框 | 字段 |
 * |---|---|
 * | 材料 | 名称 / 种类 / 牌号 grade / E(GPa) / ν / ρ(kN/m³) / α(1/℃) / design（按种类显隐，MPa） |
 * | 框架截面 | 模板（矩形 / 圆 / 管 / 方管 / H / 箱形 / T / 槽钢 / 角钢 / Z / SRC / CFST）+ 每个 part 的材料 / 尺寸 |
 * | 面截面 | 模板（矩形 / 圆形）+ 材料 + 厚度（mm） |
 * | 体块截面 | 名称 + 材料（体块只有材料引用） |
 *
 * ## v8 口径（ADR-0059）
 *
 * 材料是独立对象（`elastic.E` kPa / `density` kN/m³ / `design` kPa）；截面是
 * **parts 组合**，构件只引用 `sectionId`，没有 `materialId`。所以本对话框不再
 * 有"规范身份"下拉，也没有"截面绑定一个材料"——每个 part 自己选材料。
 *
 * ## 模板而不是任意 part 列表
 *
 * P1 用**固定模板**：uniform 单 part 的十种形状 + SRC / CFST。用户在模板里改
 * 字段 / 材料，不能增删 part。`polygon`（v7 自定义轮廓）显式不支持。
 *
 * ## 预览从哪来
 *
 * 轮廓来自 `section-outline.js`（按 part 逐个画，含 offset）；数值来自
 * `definitions-model.js` 的校验结果（换算截面法，形状公式来自同一份
 * `section-shapes` 注册表）。注册表未就绪时只省略派生数字，不按矩形猜。
 *
 * ## 错误分两层显示
 *
 *  - **校验错误**：输入框红框 + 表单内一行中文（footer 不放，避免和保存错误混）；
 *  - **服务端错误**（重名、被引用不能删、文档未打开…）：footer 里原样显示，
 *    **不关闭窗口**——用户改完可以直接重试。
 *
 * ## 关闭守卫
 *
 * 有未应用的修改时，关闭前问一句（`options.confirm` 可注入；不引入依赖）。
 * 保存成功（应用/确定）后不再问。
 */

import { canOpenDialog, openWorkbenchDialog } from './dialog-open.js'
import { t } from './i18n.js'

import {
  DESIGN_FIELDS,
  FRAME_TEMPLATES,
  I_FLANGE_FIELD_PAIRS,
  MATERIAL_KIND_OPTIONS,
  PART_ROLE_LABELS,
  PART_SHAPE_LABELS,
  SURFACE_TEMPLATES,
  blankMaterialDraft,
  blankSectionDraft,
  copyMaterialDraft,
  copySectionDraft,
  definitionRowLabel,
  designFieldKeysOfKind,
  draftWithTemplate,
  formatSectionValue,
  framePreviewPartsOfDraft,
  libraryChoices,
  materialDraftOf,
  materialsForRole,
  parseLibraryChoice,
  parseNumberText,
  partFieldsOfShape,
  sectionDraftOf,
  templateOf,
  usageCount,
  validateMaterialDraft,
  validateSectionDraft,
} from './definitions-model.js'
import { createDialogKit, onDocumentChanged } from './load-editor-dialog.js'
import { resolveConfirm } from './dialog-confirm.js'
import { dialogLockReason, dialogLocked, watchModelLock } from './lock-rules.js'
import { sectionPartsOutline } from './section-outline.js'
import { ensureSectionShapeRegistry } from './section-shape-registry.js'
import { sectionLabelOf } from './section-summary.js'
import { formatNumber } from './units.js'

/** 两个窗口的稳定 id（平台按 id 保证单实例 + 记忆位置）。 */
export const DEFINITIONS_DIALOG_IDS = {
  material: 'struct-workbench.definitions.material',
  /** 框架截面（形状口径）。与面截面是**两个入口**，编辑时不能跨类。 */
  frameSection: 'struct-workbench.definitions.frame-section',
  /** 面截面（只有厚度）。 */
  surfaceSection: 'struct-workbench.definitions.surface-section',
  /** 体块截面（只有 materialId；P1-E 端点 / 宿主桥接就绪后可用）。 */
  solidSection: 'struct-workbench.definitions.solid-section',
  /** 索截面（P4-A：材料 + 面积，无 I / J）。 */
  cableSection: 'struct-workbench.definitions.cable-section',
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
const SURFACE_DIALOG_SIZE = { size: 'xwide' }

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
/* 钢筋层数：数字框与「－ / ＋」放同一行，不让按钮被挤到下一行。 */
.defs-rebar-layers {
  display: flex;
  align-items: center;
  gap: var(--bio-space-1);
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

/* ─────────────────────── 截面轮廓预览（SVG） ─────────────────────── */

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
  // 锁定 / 求解中仍允许打开定义对话框查看字段；这里只负责让 footer 的提交、
  // 列表里的删除和导入确认等真正写文档的按钮跟着状态禁用（新建 / 复制只改
  // 本地草稿，仍可用来查看表单）。
  const lockContext = options.store
  let locked = dialogLocked(lockContext)
  let stopLockWatch = () => {}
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
    onClose: () => {
      stopLockWatch()
      options.onClose?.()
    },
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

  const lockNote = kit.element('span', 'defs-lock-note', '')
  lockNote.hidden = !locked
  if (locked) {
    lockNote.textContent = dialogLockReason(lockContext)
    lockNote.title = lockNote.textContent
  }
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
    lockNote,
    footerError,
    cancelControl.element,
    applyControl.element,
    confirmControl.element,
  )

  /** 标题旁的"未应用"标记；关掉时传 null。 */
  const dirtyMark = kit.element('span', 'defs-dirty', '未应用')

  const frame = {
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
    lockNote,
    /** 当前是否处于"只能查看"（锁定或求解中）。按钮更新逻辑统一读这里。 */
    get locked() {
      return locked
    },
    get lockReason() {
      return locked ? dialogLockReason(lockContext) : ''
    },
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

  if (lockContext !== undefined && lockContext !== null) {
    stopLockWatch = watchModelLock(lockContext, (next) => {
      locked = next
      lockNote.textContent = locked ? dialogLockReason(lockContext) : ''
      lockNote.title = lockNote.textContent
      lockNote.hidden = !locked
      // 调用方在打开时还没有定义好 refresh（函数声明会提升，但为稳妥仍由
      // 调用方通过 onLockChange 传入）。它负责把新锁态合进自己的按钮条件。
      options.onLockChange?.()
    })
  }
  return frame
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
  const allowed = enabled === true && frame.locked !== true
  // 必须走原语句柄的 `setDisabled`：直接改元素 disabled 会被随后的
  // `setApplyLabel()`（内部 update → syncDisabled）按旧 state 复位。
  if (typeof frame.applyControl?.setDisabled === 'function') {
    frame.applyControl.setDisabled(!allowed)
  } else {
    frame.applyButton.disabled = !allowed
  }
  if (typeof frame.confirmControl?.setDisabled === 'function') {
    frame.confirmControl.setDisabled(!allowed)
  } else {
    frame.confirmButton.disabled = !allowed
  }
}

/**
 * 列表项：`名称（引用数）` + 可选详情（材料 kind/grade/E、截面 parts 摘要）。
 *
 * 详情放在同一行末尾（用 ` · ` 分隔）：左列表只有 200px，拆第二行会挤掉
 * 名称；详情本来就是"帮你在同名定义之间选"的补充信息。
 */
function renderDefinitionList(frame, definitions, usage, kind, currentId, onSelect, detailOf, disabled = false) {
  const { kit } = frame
  frame.listNode.replaceChildren()
  if (!Array.isArray(definitions) || definitions.length === 0) {
    frame.listNode.append(kit.note('defs-list-empty', '还没有定义，点「新建」创建。'))
    return
  }
  for (const definition of definitions) {
    const active = definition?.id === currentId
    const base = definitionRowLabel(definition, usage, kind)
    const detail = typeof detailOf === 'function' ? detailOf(definition) : ''
    const row = kit.button({
      label: detail === '' ? base : `${base} · ${detail}`,
      className: `defs-list-item${active ? ' is-active' : ''}`,
      variant: 'ghost',
      size: 'sm',
      onClick: () => onSelect(definition?.id),
    })
    row.element.value = String(definition?.id ?? '')
    row.element.title = detail === '' ? base : `${base}\n${detail}`
    row.element.disabled = disabled === true
    frame.listNode.append(row.element)
  }
}

/* ─────────────────────────── 材料对话框 ─────────────────────────── */

/** 材料种类显示名（列表 / 标题用；未知回退原值）。 */
function materialKindLabel(kind) {
  return MATERIAL_KIND_OPTIONS.find((item) => item.value === kind)?.label ?? String(kind ?? '')
}

/** 材料列表详情：`混凝土 · C30 · E 30 GPa`。 */
function materialRowDetail(material) {
  const parts = [materialKindLabel(material?.kind)]
  const grade = typeof material?.grade === 'string' ? material.grade.trim() : ''
  if (grade !== '') parts.push(grade)
  const E = material?.elastic?.E
  if (typeof E === 'number' && Number.isFinite(E)) {
    parts.push(`E ${formatSectionValue(E / 1e6)} GPa`)
  }
  return parts.filter((text) => text !== '').join(' · ')
}

/**
 * 打开材料定义对话框。
 *
 * @param {object} api 客户端插件 facade
 * @param {{source?: object, store?: object, confirm?: Function, openLibrary?: boolean}} [options]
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
  let disposeDocumentChanged = () => {}

  const frame = createDialogFrame(api, {
    id: DEFINITIONS_DIALOG_IDS.material,
    title: '定义材料',
    ...MATERIAL_DIALOG_SIZE,
    listTitle: '材料',
    newLabel: '+ 新建',
    store: options.store,
    onLockChange: () => refresh(),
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
  const gradeInput = kit.text({
    className: 'defs-grade',
    placeholder: '如 C30 / Q355 / HRB400',
    width: MATERIAL_NAME_WIDTH,
  })
  const eInput = kit.number({ className: 'defs-E', width: MATERIAL_NUMBER_WIDTH })
  eInput.native.step = '0.1'
  const nuInput = kit.number({ className: 'defs-nu', width: MATERIAL_NUMBER_WIDTH })
  nuInput.native.step = '0.01'
  const densityInput = kit.number({ className: 'defs-density', width: MATERIAL_NUMBER_WIDTH })
  densityInput.native.step = '0.1'
  const alphaInput = kit.number({ className: 'defs-alpha', width: MATERIAL_NUMBER_WIDTH })
  alphaInput.native.step = 'any'

  // 设计强度（按 kind 显隐；界面 MPa、存储 kPa）。全部可选。
  const designInputs = new Map()
  const designRows = new Map()
  for (const [key, meta] of Object.entries(DESIGN_FIELDS)) {
    const input = kit.number({ className: `defs-design-${key}`, width: MATERIAL_NUMBER_WIDTH })
    input.native.step = '0.1'
    designInputs.set(key, input)
    const row = kit.field({
      label: meta.label,
      control: input,
      unit: 'MPa',
      row: true,
      labelWidth: MATERIAL_LABEL_WIDTH,
      help: '留空 = 规范插件按牌号 / 材料种类查表；填写时按显式设计强度覆盖。',
    })
    designRows.set(key, row)
  }

  const fields = new Map([
    ['name', nameInput],
    ['kind', kindSelect],
    ['grade', gradeInput],
    ['E', eInput],
    ['nu', nuInput],
    ['density', densityInput],
    ['alpha', alphaInput],
    ...[...designInputs].map(([key, input]) => [key, input]),
  ])

  const fieldsError = kit.note('defs-fields-error', '', 'error')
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

  const physicalCard = kit.card({ title: '物理属性（驱动分析）', className: 'defs-group' })
  physicalCard.body.append(
    kit.field({ label: '弹性模量 E', control: eInput, unit: 'GPa', row: true, labelWidth: MATERIAL_LABEL_WIDTH }).element,
    kit.field({ label: '泊松比 ν', control: nuInput, unit: '—', row: true, labelWidth: MATERIAL_LABEL_WIDTH }).element,
    kit.field({ label: '密度 ρ', control: densityInput, unit: 'kN/m³', row: true, labelWidth: MATERIAL_LABEL_WIDTH }).element,
    kit.field({
      label: '线膨胀系数 α',
      control: alphaInput,
      unit: '1/℃',
      row: true,
      labelWidth: MATERIAL_LABEL_WIDTH,
      help: '温度荷载缺省取这里的 α（1/℃）。留空 = 该材料不参与温度作用。',
    }).element,
  )
  const designCard = kit.card({
    title: '设计强度（按材料种类显示；可选）',
    className: 'defs-group defs-design-card',
  })
  designCard.body.append(
    ...[...designRows.values()].map((row) => row.element),
    kit.note(
      'defs-design-note',
      '设计强度只供规范验算使用；弹性求解不读它。留空时规范插件按 grade 查表。',
      'muted',
    ),
  )

  frame.formPane.append(
    kit.field({ label: '名称', control: nameInput, row: true, labelWidth: MATERIAL_LABEL_WIDTH }).element,
    kit.field({ label: '种类', control: kindSelect, row: true, labelWidth: MATERIAL_LABEL_WIDTH }).element,
    kit.field({
      label: '牌号 grade',
      control: gradeInput,
      row: true,
      labelWidth: MATERIAL_LABEL_WIDTH,
      help: '规范牌号（C30 / Q355 / HRB400）。设计规范按它查强度设计值；留空则验算按材料种类给默认口径。',
    }).element,
    physicalCard.element,
    designCard.element,
    fieldsError,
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
  kindSelect.element.addEventListener('change', () => {
    draft.kind = kindSelect.value
    dirty = true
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
    return validateMaterialDraft(draft, {
      ...(snapshot === null ? {} : { materials: snapshot.materials }),
      ...(currentId === null ? {} : { selfId: currentId }),
    })
  }

  /** 设计强度行按材料种类显隐（混凝土 fc/ft/fcu；钢 / 钢筋 / 铝合金 fy/fu；木材 ft0/fc0/fm/fv）。 */
  function renderDesignVisibility() {
    const keys = new Set(designFieldKeysOfKind(draft.kind))
    let any = false
    for (const [key, row] of designRows) {
      const visible = keys.has(key)
      setFormSectionVisible(row.element, visible)
      if (visible) any = true
    }
    setFormSectionVisible(designCard.element, any)
  }

  function refresh() {
    const validation = currentValidation()
    paintFieldErrors(fields, validation.errors)
    fieldsError.textContent = validation.errors[0]?.message ?? ''
    setSubmitEnabled(frame, !saving && validation.errors.length === 0)
    frame.setApplyLabel(saving ? t('workbench.dialog.saving') : t('dialog.apply'))
    frame.setConfirmLabel(saving ? t('workbench.dialog.saving') : t('dialog.ok'))
    frame.copyButton.disabled = saving
    frame.deleteButton.disabled = saving || frame.locked || currentId === null
    importButton.setDisabled(saving)
    frame.handle.setTitleSuffix(dirty ? frame.dirtyMark : null)
    renderDesignVisibility()
    updateUsage()
  }

  function updateUsage() {
    if (snapshot === null) {
      usageText.textContent = ''
      return
    }
    if (currentId === null) {
      usageText.textContent = draft.name.trim() === '' ? '' : '新定义：保存后才会被截面引用。'
      return
    }
    usageText.textContent = `被 ${usageCount(snapshot.usage, 'material', currentId)} 条截面 / 构件引用。`
  }

  function renderForm() {
    nameInput.setValue(draft.name)
    kindSelect.setValue(draft.kind)
    gradeInput.setValue(draft.grade)
    eInput.setValue(draft.E)
    nuInput.setValue(draft.nu)
    densityInput.setValue(draft.density)
    alphaInput.setValue(draft.alpha)
    for (const [key, input] of designInputs) input.setValue(draft[key])
    refresh()
  }

  function renderList() {
    const materials = snapshot === null ? [] : snapshot.materials
    renderDefinitionList(
      frame,
      materials,
      snapshot?.usage,
      'material',
      currentId,
      async (id) => {
        if (id === currentId) return
        if (!(await confirmDiscard())) return
        selectMaterial(id)
      },
      materialRowDetail,
    )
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
      frame.footerError.textContent = result?.error?.message ?? '删除失败，但服务端没有给出原因。'
      refresh()
      return
    }
    dirty = false
    currentId = null
    await reload()
    api.setStatus?.(`已删除材料 ${name}（Ctrl+Z 撤销）`)
  }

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
    confirmImport.setDisabled(frame.locked)
    if (frame.locked) confirmImport.element.title = frame.lockReason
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

  disposeDocumentChanged = onDocumentChanged(source, () => {
    if (closed || saving) return
    void (dirty ? reloadListOnly() : reload())
  })

  renderForm()
  frame.listNode.append(kit.note('defs-list-loading', '正在读取定义…', 'muted'))
  void (async () => {
    try {
      await reload()
      if (options.openLibrary === true && !closed) await openLibraryPicker()
    } catch (error) {
      frame.footerError.textContent = `读取定义失败：${messageOf(error)}`
    }
  })()

  return frame.handle
}

/* ─────────────────────────── 截面对话框 ─────────────────────────── */

/**
 * 截面形状注册表的**浏览器默认来源**：服务端下发的 `bio-struct-analysis` dist。
 *
 * v8 的形状公式仍只有这一份实现（`section-shapes.ts`）；定义对话框的预览与
 * 属性面板的派生量都从这里取。函数缓存 promise：同一页面打开两次不重复下载。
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
        browserShapesPromise = null
        throw error
      })
  }
  return browserShapesPromise
}

/** 准备形状注册表：数组 / 注册表 / 函数（同步或异步）都接受。 */
async function prepareSectionShapes(input) {
  if (Array.isArray(input)) {
    const { setSectionShapeSpecs } = await import('./section-shape-registry.js')
    setSectionShapeSpecs(input)
    return input
  }
  if (input !== null && typeof input === 'object' && typeof input.list === 'function') {
    const { setSectionShapeSpecs } = await import('./section-shape-registry.js')
    const list = input.list()
    setSectionShapeSpecs(list)
    return list
  }
  if (typeof input === 'function') {
    await ensureSectionShapeRegistry(input)
    return null
  }
  await ensureSectionShapeRegistry(loadSectionShapesFromVendor)
  return null
}

/** 草稿的 part 数组（面截面按厚度合成一个 part）。 */
function draftPartsForPreview(draft) {
  if (draft?.category === 'surface') {
    const thicknessMm = parseNumberText(draft?.thickness)
    if (!Number.isFinite(thicknessMm) || thicknessMm <= 0) return undefined
    const thickness = thicknessMm / 1000
    const materialId = typeof draft.materialId === 'string' ? draft.materialId : ''
    return [
      draft?.template === 'circle'
        ? { id: 'part-1', role: 'other', materialId, shape: 'circle', diameter: thickness }
        : { id: 'part-1', role: 'other', materialId, shape: 'rect', width: thickness, height: thickness },
    ]
  }
  // 框架：与校验共用同一套字段 / 钢筋布置公式（`framePreviewPartsOfDraft`），
  // 只是不要求材料先选好——轮廓与尺寸不依赖材料。
  return framePreviewPartsOfDraft(draft, draft?.__materials ?? [])
}

/**
 * 打开截面定义对话框（框架 / 面 / 体块共用骨架，按 `category` 固定口径）。
 *
 * @param {object} api 客户端插件 facade
 * @param {{
 *   source?: object, store?: object, shapes?: object[]|object|Function,
 *   confirm?: Function, openLibrary?: boolean,
 *   category?: 'frame'|'surface'|'solid',
 * }} [options]
 * @returns {object | undefined} 平台对话框句柄；宿主不支持编辑时返回 undefined
 */
export function openSectionDialog(api, options = {}) {
  if (!canOpenDialog(api)) {
    throw new Error('openSectionDialog 需要对话框能力（api.openDialogShell / api.openDialog）：请在客户端插件 facade 上转发平台对话框能力。')
  }
  const source = resolveSource(api, options)
  if (source === undefined || typeof source.definitions !== 'function') {
    api.notify?.(
      '截面定义：结构工作台数据源没有定义编辑能力（缺 definitions / saveSection）。' +
        '请确认宿主已升级 /api/struct/definitions，并给 api.structWorkbench 接上定义命令客户端。',
      'error',
    )
    return undefined
  }

  const category =
    options.category === 'surface'
      ? 'surface'
      : options.category === 'solid'
        ? 'solid'
        : options.category === 'cable'
          ? 'cable'
          : 'frame'
  const surfaceMode = category === 'surface'
  const solidMode = category === 'solid'
  const cableMode = category === 'cable'
  const collectionKey = surfaceMode
    ? 'surfaceSections'
    : solidMode
      ? 'solidSections'
      : cableMode
        ? 'cableSections'
        : 'frameSections'
  const usageKind = surfaceMode
    ? 'surface-section'
    : solidMode
      ? 'solid-section'
      : cableMode
        ? 'cable-section'
        : 'frame-section'
  let snapshot = null
  let currentId = null
  let draft = blankSectionDraft(category)
  let dirty = false
  let saving = false
  let closed = false
  let disposeDocumentChanged = () => {}
  /** part 控件：index → { select, fields: Map }（每次 renderParts 重建）。 */
  let partControls = []

  const sectionKindKey = solidMode
    ? 'workbench.definitions.solid-section'
    : cableMode
      ? 'workbench.definitions.cable-section'
      : surfaceMode
        ? 'workbench.definitions.surface-section'
        : 'workbench.definitions.frame-section'
  const dialogTitle = t(`${sectionKindKey}-title`)
  // 截面库目前只覆盖框架截面；索/体块/面（含张拉膜）有独立的数据结构和
  // 服务端接口，不能复用只调用 addFrameSection 的 importSection。隐藏入口，
  // 避免出现"导入成功却进了另一类列表"的错误。
  const canImportFromLibrary = !surfaceMode && !solidMode && !cableMode

  const frame = createDialogFrame(api, {
    id: surfaceMode
      ? DEFINITIONS_DIALOG_IDS.surfaceSection
      : solidMode
        ? DEFINITIONS_DIALOG_IDS.solidSection
        : cableMode
          ? DEFINITIONS_DIALOG_IDS.cableSection
          : DEFINITIONS_DIALOG_IDS.frameSection,
    title: dialogTitle,
    ...(surfaceMode ? SURFACE_DIALOG_SIZE : SECTION_DIALOG_SIZE),
    listTitle: t(sectionKindKey),
    newLabel: '+ 新建',
    store: options.store,
    onLockChange: () => refresh(),
    confirm: options.confirm,
    isDirty: () => dirty && !closed,
    onClose: () => {
      closed = true
      disposeDocumentChanged()
      disposeDocumentChanged = () => {}
    },
    onNew: async () => {
      if (saving) return
      if (!(await confirmDiscard())) return
      frame.footerError.textContent = ''
      currentId = null
      draft = blankSectionDraft(category)
      dirty = false
      renderForm()
      renderList()
    },
    onCopy: async () => {
      if (saving) return
      if (!(await confirmDiscard())) return
      frame.footerError.textContent = ''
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
    placeholder: solidMode
      ? '如 基础体块'
      : cableMode
        ? '如 主索 φ50'
        : surfaceMode
          ? '如 板 120'
          : '如 KL-1 300×600',
    width: SECTION_NAME_WIDTH,
  })
  const templateSelect = kit.select({
    className: 'defs-template',
    width: SECTION_SHAPE_WIDTH,
    options: solidMode || cableMode ? [] : (surfaceMode ? SURFACE_TEMPLATES : FRAME_TEMPLATES).map((item) => ({
      value: item.value,
      label: item.label,
    })),
  })
  const templateField = kit.field({
    label: '模板',
    control: templateSelect,
    row: true,
    labelWidth: SECTION_LABEL_WIDTH,
    help: solidMode || cableMode
      ? undefined
      : '模板决定 part 的构成。uniform 模板只有一个 part；SRC / CFST 是固定组合，不能再增删 part。',
  })

  // 面截面：厚度（界面 mm）。
  const surfaceThicknessInput = kit.number({
    className: 'defs-surface-thickness',
    width: SECTION_NUMBER_WIDTH,
  })
  surfaceThicknessInput.native.step = 'any'
  const surfaceThicknessField = kit.field({
    label: '厚度 t',
    control: surfaceThicknessInput,
    unit: 'mm',
    help: '壳只用厚度：膜刚度 E·t、弯曲刚度 E·t³/(12(1−ν²))。材料在下面的 part 里选。',
    row: true,
    labelWidth: SECTION_LABEL_WIDTH,
  })

  // 张拉膜预张力（P4-B）：面内**无应力应变**（无量纲，负值 = 预张）。
  // 只对 behavior=tension-membrane 的构件生效；其它行为引用带预张力的截面
  // 由文档校验 / 派生显式拒绝（不静默忽略）。
  const surfacePrestrainXInput = kit.number({
    className: 'defs-surface-prestrain-x',
    width: SECTION_NUMBER_WIDTH,
  })
  surfacePrestrainXInput.native.step = 'any'
  const surfacePrestrainXField = kit.field({
    label: '预张应变 εx',
    control: surfacePrestrainXInput,
    unit: '—',
    help: '面内无应力应变（无量纲），**负值 = 预张**；留空 = 0。只对「张拉膜（只拉）」生效。' +
      '等双轴预张 εx = εy = −ε 时单位宽度预张力 N₀ = E·t·ε/(1−ν)。',
    row: true,
    labelWidth: SECTION_LABEL_WIDTH,
  })
  const surfacePrestrainYInput = kit.number({
    className: 'defs-surface-prestrain-y',
    width: SECTION_NUMBER_WIDTH,
  })
  surfacePrestrainYInput.native.step = 'any'
  const surfacePrestrainYField = kit.field({
    label: '预张应变 εy',
    control: surfacePrestrainYInput,
    unit: '—',
    help: '同 εx：无量纲无应力应变，负值 = 预张；留空 = 0。',
    row: true,
    labelWidth: SECTION_LABEL_WIDTH,
  })

  // 索截面：面积按 mm² 输入（工程习惯），保存时换算成 m²。
  const cableAreaInput = kit.number({
    className: 'defs-cable-area',
    width: SECTION_NUMBER_WIDTH,
  })
  cableAreaInput.native.step = 'any'
  const cableAreaField = kit.field({
    label: '面积 A',
    control: cableAreaInput,
    unit: 'mm²',
    help: '索只受轴力，A 是唯一的几何量（无 I / J）。存储仍按 m²。',
    row: true,
    labelWidth: SECTION_LABEL_WIDTH,
  })

  const partsHost = kit.element('div', 'defs-parts')
  const partsError = kit.note('defs-parts-error', '', 'error')
  const materialNote = kit.note(
    'defs-material',
    'v8 的截面由 parts 组成：每个 part 自己引用材料，构件只引用截面（没有构件级材料）。',
    'muted',
  )

  const outlineBox = kit.element('div', 'defs-outline')
  const outlineTitle = kit.element('div', 'defs-outline-title', t('workbench.section.preview-title'))
  const outlineBody = kit.element('div', 'defs-outline-body')
  outlineBox.append(outlineTitle, outlineBody)

  const previewBox = kit.element('div', 'defs-preview')
  const previewTitle = kit.element('div', 'defs-preview-title', '特性预览（parts 换算截面）')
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
  const topError = kit.note('defs-section-error', '', 'error')
  topError.hidden = true
  const usageText = kit.note('defs-usage', '')

  const nameField = kit.field({
    label: '名称',
    control: nameInput,
    row: true,
    labelWidth: SECTION_LABEL_WIDTH,
  })

  // 组合元数据：type / referenceMaterialId / code / confinement / slip。
  // 本阶段**只保存**，不做规范规则校验；全部可留空（参考材料留空 = 用混凝土）。
  const compositeTypeText = kit.element('span', 'defs-composite-type', '')
  const compositeReference = kit.select({
    className: 'defs-composite-reference',
    width: SECTION_SHAPE_WIDTH,
  })
  const compositeCode = kit.text({ className: 'defs-composite-code', width: 220 })
  const compositeConfinement = kit.text({ className: 'defs-composite-confinement', width: 200 })
  const compositeSlip = kit.text({ className: 'defs-composite-slip', width: 200 })
  const compositeError = kit.note('defs-composite-error', '', 'error')
  const compositeCard = kit.card({ title: '组合元数据', className: 'defs-group defs-composite-card' })
  compositeCard.body.append(
    kit.field({
      label: '组合类型',
      control: { element: compositeTypeText },
      row: true,
      labelWidth: SECTION_LABEL_WIDTH,
      help: '类型由模板决定：SRC 型钢混凝土 / CFST 圆管或方管混凝土。本阶段不做规范验算。',
    }).element,
    kit.field({
      label: '参考材料',
      control: compositeReference,
      row: true,
      labelWidth: SECTION_LABEL_WIDTH,
      help: '换算截面以它的 E 为基准；留空 = 用混凝土 part 的材料。',
    }).element,
    kit.field({
      label: '规范 code',
      control: compositeCode,
      row: true,
      labelWidth: SECTION_LABEL_WIDTH,
      help: '仅作为标注保存（如 GB 50936 / JGJ 138），本阶段不据此做任何规则校验；可留空。',
    }).element,
    kit.field({
      label: '约束 confinement',
      control: compositeConfinement,
      row: true,
      labelWidth: SECTION_LABEL_WIDTH,
      help: '只保存文本（如 圆钢管约束 / 方钢管约束）；留空允许，本阶段不做规范判定。',
    }).element,
    kit.field({
      label: '滑移 slip',
      control: compositeSlip,
      row: true,
      labelWidth: SECTION_LABEL_WIDTH,
      help: '只保存文本（如 完全组合 / 滑移）；留空允许，本阶段不做规范判定。',
    }).element,
    compositeError,
  )

  const partsCard = kit.card({ title: 'parts（几何 + 材料）', className: 'defs-group defs-params-card' })
  // 尺寸按米输入、预览里的标注按毫米：口径必须写清楚。
  const partsUnitNote = kit.note('defs-params-unit', '输入单位：m；预览中的尺寸标注为 mm。', 'muted')
  partsUnitNote.hidden = solidMode || cableMode
  partsCard.body.append(partsUnitNote, partsHost, partsError)
  const previewCard = kit.card({ title: '特性', className: 'defs-group' })
  previewCard.body.append(outlineBox, previewBox)

  const formColumns = kit.element('div', 'defs-form-columns')
  const formMain = kit.element('div', 'defs-form-main')
  const formAside = kit.element('div', 'defs-form-aside')
  formAside.append(previewCard.element)
  // 条件字段不能把 null 直接交给 DOM：`Element.append(null)` 会把 null 变成
  // 文本节点 "null"（框架 / 索截面各出现四次、面 / 体块也会漏出）。这里先
  // 过滤掉不显示的字段，再一次性挂载。
  formMain.append(
    ...[
      nameField.element,
      templateField.element,
      solidMode ? null : cableMode ? null : materialNote,
      partsCard.element,
      compositeCard.element,
      surfaceMode ? surfaceThicknessField.element : null,
      surfaceMode ? surfacePrestrainXField.element : null,
      surfaceMode ? surfacePrestrainYField.element : null,
      cableMode ? cableAreaField.element : null,
      canImportFromLibrary ? importButton.element : null,
      canImportFromLibrary ? importArea : null,
      topError,
      usageText,
    ].filter((element) => element !== null && element !== undefined),
  )
  formColumns.append(formMain, formAside)
  frame.formPane.append(formColumns)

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

  nameInput.native.addEventListener('input', () => {
    if (saving) return
    draft.name = nameInput.value
    dirty = true
    refresh()
  })
  /** 组合元数据：留空就写空串（保存时校验会省略空字段）。 */
  function setCompositeValue(key, value) {
    draft.composite = {
      referenceMaterialId:
        typeof draft.composite?.referenceMaterialId === 'string' ? draft.composite.referenceMaterialId : '',
      code: typeof draft.composite?.code === 'string' ? draft.composite.code : '',
      confinement: typeof draft.composite?.confinement === 'string' ? draft.composite.confinement : '',
      slip: typeof draft.composite?.slip === 'string' ? draft.composite.slip : '',
      [key]: value,
    }
    dirty = true
    refresh()
  }
  compositeReference.element.addEventListener('change', () =>
    setCompositeValue('referenceMaterialId', compositeReference.value),
  )
  compositeCode.native.addEventListener('input', () => setCompositeValue('code', compositeCode.value))
  compositeConfinement.native.addEventListener('input', () =>
    setCompositeValue('confinement', compositeConfinement.value),
  )
  compositeSlip.native.addEventListener('input', () => setCompositeValue('slip', compositeSlip.value))
  surfaceThicknessInput.native.addEventListener('input', () => {
    draft.thickness = surfaceThicknessInput.value
    dirty = true
    // 面截面的自动名：空名或自动名 `面 <t>` 随厚度走。
    const mm = parseNumberText(surfaceThicknessInput.value)
    if (Number.isFinite(mm) && mm > 0) {
      const auto = `面 ${formatNumber(mm)}`
      if (draft.name.trim() === '' || /^面\s*\d+(?:\.\d+)?$/.test(draft.name.trim())) {
        draft.name = auto
        nameInput.setValue(auto)
      }
    }
    refresh()
  })
  surfacePrestrainXInput.native.addEventListener('input', () => {
    draft.prestrainX = surfacePrestrainXInput.value
    dirty = true
    refresh()
  })
  surfacePrestrainYInput.native.addEventListener('input', () => {
    draft.prestrainY = surfacePrestrainYInput.value
    dirty = true
    refresh()
  })
  templateSelect.element.addEventListener('change', () => {
    draft = draftWithTemplate(draft, templateSelect.value)
    dirty = true
    renderParts()
    refresh()
  })
  cableAreaInput.native.addEventListener('input', () => {
    if (saving) return
    draft.areaMm2 = cableAreaInput.value
    dirty = true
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

  /** 当前文档材料（草稿预览 / 下拉都用它）。 */
  function materialsOfSnapshot() {
    return snapshot === null || !Array.isArray(snapshot.materials) ? [] : snapshot.materials
  }

  /** 体块 / 索的材料下拉：空值有占位项；引用不存在的材料时显式标出。 */
  function materialSelectionOptions(withKind) {
    const materials = materialsOfSnapshot()
    const options = [{ value: '', label: '请选择材料…' }]
    for (const material of materials) {
      options.push({
        value: material.id,
        label: withKind
          ? `${String(material.name ?? material.id)}（${materialKindLabel(material.kind)}）`
          : String(material.name ?? material.id),
      })
    }
    const current = typeof draft.materialId === 'string' ? draft.materialId : ''
    if (current !== '' && !materials.some((material) => String(material.id) === current)) {
      options.push({ value: current, label: `已缺失（#${current}）` })
    }
    return options
  }

  function currentValidation() {
    return validateSectionDraft(draft, {
      materials: materialsOfSnapshot(),
      ...(snapshot === null
        ? {}
        : { sections: Array.isArray(snapshot[collectionKey]) ? snapshot[collectionKey] : [] }),
      ...(currentId === null ? {} : { selfId: currentId }),
      category,
    })
  }

  function refresh() {
    draft.__materials = materialsOfSnapshot()
    const validation = currentValidation()
    const elements = new Map([
      ['name', nameInput],
      ['template', templateSelect],
      ['thickness', surfaceThicknessInput],
      ['prestrainX', surfacePrestrainXInput],
      ['prestrainY', surfacePrestrainYInput],
      ['areaMm2', cableAreaInput],
      ['materialId', partControls[0]?.select],
      ['composite.referenceMaterialId', compositeReference],
      ['composite.code', compositeCode],
      ['composite.confinement', compositeConfinement],
      ['composite.slip', compositeSlip],
    ])
    for (const [index, control] of partControls.entries()) {
      elements.set(`parts.${String(index)}.materialId`, control.select)
      for (const [key, input] of control.fields) {
        elements.set(`parts.${String(index)}.${key}`, input)
      }
      if (control.offset !== undefined) elements.set(`parts.${String(index)}.offset`, control.offset)
      if (control.rebarTotal !== undefined) {
        control.rebarTotal.textContent = rebarTotalText(draft.parts[index] ?? {})
      }
    }
    paintFieldErrors(elements, validation.errors)
    partsError.textContent =
      validation.errors.find((error) => String(error.field).startsWith('parts'))?.message ?? ''
    const topSectionError = validation.errors.find((error) => {
      const field = String(error.field ?? '')
      return !field.startsWith('parts') && !field.startsWith('section-composite')
    })
    topError.hidden = topSectionError === undefined
    topError.textContent = topSectionError?.message ?? ''

    const template = templateOf(draft.template, 'frame')
    const compositeMode = !solidMode && !surfaceMode && !cableMode && template?.kind === 'composite'
    setFormSectionVisible(templateField.element, !solidMode && !cableMode)
    setFormSectionVisible(compositeCard.element, compositeMode)
    if (compositeMode) {
      compositeTypeText.textContent = `${String(template.compositeType ?? '')}（${String(template.label ?? '')}）`
    }
    compositeError.textContent = compositeMode
      ? (validation.errors.find((error) => String(error.field).startsWith('section-composite'))?.message ?? '')
      : ''
    compositeReference.setDisabled(saving)
    compositeCode.setDisabled(saving)
    compositeConfinement.setDisabled(saving)
    compositeSlip.setDisabled(saving)

    setSubmitEnabled(frame, !saving && validation.errors.length === 0)
    frame.setApplyLabel(saving ? t('workbench.dialog.saving') : t('dialog.apply'))
    frame.setConfirmLabel(saving ? t('workbench.dialog.saving') : t('dialog.ok'))
    frame.copyButton.disabled = saving
    frame.deleteButton.disabled = saving || frame.locked || currentId === null
    importButton.setDisabled(saving)
    nameInput.setDisabled(saving)
    frame.newButton.disabled = saving
    // 索截面没有模板；材料在 parts 卡里选，面积在独立字段里。
    templateSelect.disabled = saving || cableMode || solidMode
    surfaceThicknessInput.setDisabled(saving)
    surfacePrestrainXInput.setDisabled(saving)
    surfacePrestrainYInput.setDisabled(saving)
    cableAreaInput.setDisabled(saving)
    for (const [index, control] of partControls.entries()) {
      control.select.setDisabled(saving)
      for (const input of control.fields.values()) input.setDisabled(saving)
      if (control.bottomLinked !== undefined) {
        const linked = draft.parts[index]?.bottomLinked !== false
        control.bottomLinked.setDisabled(saving)
        for (const input of control.bottomInputs ?? []) input.setDisabled(saving || linked)
      }
    }
    for (const child of frame.listNode.children) {
      if (child.tagName === 'BUTTON') child.disabled = saving
    }
    frame.handle.setTitleSuffix(dirty ? frame.dirtyMark : null)
    renderPreview(validation.preview)
    updateUsage()
  }

  /** 钢筋层总根数提示（层数 × 每层根数）；refresh 里跟着输入实时更新。 */
  function rebarTotalText(draftPart) {
    const layers = Math.round(parseNumberText(draftPart?.fields?.layers ?? ''))
    const bars = Math.round(parseNumberText(draftPart?.fields?.barCount ?? ''))
    return Number.isFinite(layers) && layers > 0 && Number.isFinite(bars) && bars > 0
      ? `共 ${String(layers * bars)} 根（${String(layers)} 层 × 每层 ${String(bars)} 根），positions 自动生成。`
      : '填写层数 / 每层根数 / 直径 / 保护层后自动生成钢筋位置。'
  }

  function renderParts() {
    partsHost.replaceChildren()
    partControls = []
    if (solidMode) {
      const materialSelect = kit.select({
        className: 'defs-solid-material',
        width: SECTION_SHAPE_WIDTH,
        options: materialSelectionOptions(false),
      })
      materialSelect.setValue(draft.materialId ?? '')
      materialSelect.element.addEventListener('change', () => {
        if (saving) return
        draft.materialId = materialSelect.value
        dirty = true
        refresh()
      })
      partControls.push({ select: materialSelect, fields: new Map() })
      partsHost.append(
        kit.field({
          label: '材料',
          control: materialSelect,
          row: true,
          labelWidth: SECTION_LABEL_WIDTH,
          help: '体块截面只有材料引用：E / ν / density 全部来自这块材料，没有 A/Iv/Iw。',
        }).element,
      )
      return
    }
    if (cableMode) {
      const materialSelect = kit.select({
        className: 'defs-cable-material',
        width: SECTION_SHAPE_WIDTH,
        options: materialSelectionOptions(true),
      })
      materialSelect.setValue(draft.materialId ?? '')
      materialSelect.element.addEventListener('change', () => {
        if (saving) return
        draft.materialId = materialSelect.value
        dirty = true
        refresh()
      })
      partControls.push({ select: materialSelect, fields: new Map() })
      partsHost.append(
        kit.field({
          label: '材料',
          control: materialSelect,
          row: true,
          labelWidth: SECTION_LABEL_WIDTH,
          help: '索的 E / density 全部来自这块材料；截面本身只有面积 A（无 I / J）。',
        }).element,
      )
      return
    }
    if (surfaceMode) {
      const materialSelect = kit.select({
        className: 'defs-surface-material',
        width: SECTION_SHAPE_WIDTH,
        options: materialsOfSnapshot().map((material) => ({ value: material.id, label: material.name })),
      })
      materialSelect.setValue(draft.materialId ?? '')
      materialSelect.element.addEventListener('change', () => {
        draft.materialId = materialSelect.value
        dirty = true
        refresh()
      })
      const row = kit.field({
        label: '材料',
        control: materialSelect,
        row: true,
        labelWidth: SECTION_LABEL_WIDTH,
        help: '面截面的 part 用这块材料；构件不再另选材料。',
      })
      partControls.push({ select: materialSelect, fields: new Map() })
      partsHost.append(row.element)
      return
    }

    // 框架：模板的每个 part 一张子卡（固定构成，不能增删）。
    const template = templateOf(draft.template, 'frame')
    const descriptors = Array.isArray(template?.parts) ? template.parts : []
    for (const [index, descriptor] of descriptors.entries()) {
      const draftPart = draft.parts[index] ?? {}
      const role = descriptor.role
      const allowed = role === null ? materialsOfSnapshot() : materialsForRole(materialsOfSnapshot(), role)
      const card = kit.card({
        title: `part-${String(index + 1)} · ${PART_SHAPE_LABELS[descriptor.shape] ?? descriptor.shape}${
          role === null ? '' : ` · ${PART_ROLE_LABELS[role] ?? role}`
        }`,
        className: 'defs-group defs-part-card',
      })
      const materialSelect = kit.select({
        className: `defs-part-material defs-part-${String(index)}-material`,
        width: SECTION_SHAPE_WIDTH,
        options: allowed.map((material) => ({
          value: material.id,
          label: `${material.name}${material.kind === undefined ? '' : `（${materialKindLabel(material.kind)}）`}`,
        })),
      })
      materialSelect.setValue(draftPart.materialId ?? '')
      materialSelect.element.addEventListener('change', () => {
        draft.parts[index] = { ...draft.parts[index], materialId: materialSelect.value }
        dirty = true
        refresh()
      })
      const fields = new Map()
      const bottomInputs = new Map()
      let bottomLinkedControl
      const nodes = [
        kit.field({
          label: '材料',
          control: materialSelect,
          row: true,
          labelWidth: SECTION_LABEL_WIDTH,
          help:
            role === null
              ? `角色按材料种类自动判断（${MATERIAL_KIND_OPTIONS.map((item) => item.label).join(' / ')}）。`
              : `这个 part 的 role = ${role}（${PART_ROLE_LABELS[role] ?? role}），只列出兼容的材料。`,
        }).element,
      ]
      for (const field of partFieldsOfShape(descriptor.shape)) {
        const linkedBottomKey =
          descriptor.shape === 'I'
            ? I_FLANGE_FIELD_PAIRS.find(([, top]) => top === field.key)?.[0]
            : undefined
        const isBottomField =
          descriptor.shape === 'I' &&
          I_FLANGE_FIELD_PAIRS.some(([bottom]) => bottom === field.key)
        if (field.key === 'bottomFlangeWidth' && descriptor.shape === 'I') {
          bottomLinkedControl = kit.checkbox({
            className: `defs-part-${String(index)}-bottom-linked`,
            label: '下翼缘与上翼缘相同（联动）',
            checked: draftPart.bottomLinked !== false,
            onChange: (checked) => {
              const nextFields = { ...(draft.parts[index].fields ?? {}) }
              if (checked) {
                for (const [bottom, top] of I_FLANGE_FIELD_PAIRS) {
                  if (typeof nextFields[top] === 'string') nextFields[bottom] = nextFields[top]
                  const bottomInput = fields.get(bottom)
                  if (bottomInput !== undefined && typeof nextFields[bottom] === 'string') {
                    bottomInput.setValue(nextFields[bottom])
                  }
                }
              }
              draft.parts[index] = {
                ...draft.parts[index],
                bottomLinked: checked,
                fields: nextFields,
              }
              dirty = true
              refresh()
            },
          })
          nodes.push(
            kit.field({
              label: '翼缘联动',
              control: bottomLinkedControl,
              row: true,
              labelWidth: SECTION_LABEL_WIDTH,
              help: '勾选时下翼缘宽 / 厚自动等于上翼缘；取消后可分别输入（v10 腹板净高 = h − 上翼缘厚 − 下翼缘厚）。',
            }).element,
          )
        }
        const input = kit.number({
          className: `defs-part-field defs-part-${String(index)}-${field.key}`,
          value: draftPart.fields?.[field.key] ?? '',
          width: SECTION_NUMBER_WIDTH,
        })
        input.native.step = 'any'
        input.native.addEventListener('input', () => {
          draft.parts[index] = {
            ...draft.parts[index],
            fields: { ...(draft.parts[index].fields ?? {}), [field.key]: input.value },
          }
          // 联动：上翼缘改动时把下翼缘草稿与输入框同步到同一个值。
          if (linkedBottomKey !== undefined && draft.parts[index].bottomLinked !== false) {
            draft.parts[index].fields[linkedBottomKey] = input.value
            fields.get(linkedBottomKey)?.setValue(input.value)
          }
          dirty = true
          refresh()
        })
        fields.set(field.key, input)
        if (isBottomField) bottomInputs.set(field.key, input)
        // 钢筋层数：输入框 + 「－ / ＋」放在同一个 flex 行里（否则按钮会被
        // 表单的行式布局挤到下一行）。
        let control = input
        if (descriptor.shape === 'rebar-layer' && field.key === 'layers') {
          const layerRow = kit.element('div', 'defs-rebar-layers')
          // 加 / 删层：至少上下两层（min 2）。改的是草稿字段，保存时总根数与
          // positions 一起重算，不直接改 v8 文档。
          const stepLayers = (delta) => {
            const current = Math.round(parseNumberText(input.value))
            const base = Number.isFinite(current) && current > 0 ? current : 2
            const next = Math.max(2, base + delta)
            input.setValue(String(next))
            draft.parts[index] = {
              ...draft.parts[index],
              fields: { ...(draft.parts[index].fields ?? {}), layers: String(next) },
            }
            dirty = true
            refresh()
          }
          const minusButton = kit.button({
            label: '－',
            className: 'defs-rebar-layers-minus',
            size: 'sm',
            variant: 'secondary',
            onClick: () => stepLayers(-1),
          })
          const plusButton = kit.button({
            label: '＋',
            className: 'defs-rebar-layers-plus',
            size: 'sm',
            variant: 'secondary',
            onClick: () => stepLayers(1),
          })
          layerRow.append(input.element, minusButton.element, plusButton.element)
          control = { element: layerRow }
        }
        const fieldHandle = kit.field({
          label: field.label,
          control,
          // 层数 / 每层根数是计数，不挂长度单位；几何字段才用 m。
          unit:
            descriptor.shape === 'rebar-layer' &&
            (field.key === 'layers' || field.key === 'barCount')
              ? undefined
              : 'm',
          row: true,
          labelWidth: SECTION_LABEL_WIDTH,
          help:
            descriptor.shape === 'rebar-layer'
              ? field.key === 'cover'
                ? '保护层从混凝土边缘量到最外排钢筋表面；层数 × 每层根数沿内缩矩形网格自动布置。'
                : field.key === 'layers'
                  ? '层数 ≥ 2（上下排钢筋）；「－ / ＋」即删 / 加一层，positions 自动重算。'
                  : field.key === 'barCount'
                    ? '每层根数；层数 × 每层根数 = 总根数（positions.length = barCount）。'
                    : '纵筋直径；截面面积与惯性矩按每根钢筋的圆截面累加。'
              : undefined,
        })
        nodes.push(fieldHandle.element)
      }
      let rebarTotal
      if (descriptor.shape === 'rebar-layer') {
        rebarTotal = kit.note('defs-rebar-total', rebarTotalText(draftPart), 'muted')
        nodes.push(rebarTotal)
      }
      let offsetControl
      if (descriptor.offset === true || draftPart.offset !== undefined) {
        const offset = draftPart.offset ?? { y: '0', z: '0' }
        const offsetY = kit.number({
          className: `defs-part-field defs-part-${String(index)}-offset-y`,
          value: offset.y ?? '0',
          width: SECTION_NUMBER_WIDTH,
        })
        const offsetZ = kit.number({
          className: `defs-part-field defs-part-${String(index)}-offset-z`,
          value: offset.z ?? '0',
          width: SECTION_NUMBER_WIDTH,
        })
        offsetY.native.step = 'any'
        offsetZ.native.step = 'any'
        const updateOffset = (key, value) => {
          draft.parts[index] = {
            ...draft.parts[index],
            offset: { ...(draft.parts[index].offset ?? { y: '0', z: '0' }), [key]: value },
          }
          dirty = true
          refresh()
        }
        offsetY.native.addEventListener('input', () => updateOffset('y', offsetY.value))
        offsetZ.native.addEventListener('input', () => updateOffset('z', offsetZ.value))
        offsetControl = {
          setInvalid(invalid) {
            offsetY.setInvalid(invalid)
            offsetZ.setInvalid(invalid)
          },
        }
        nodes.push(
          kit.field({
            label: '偏置 y',
            control: offsetY,
            unit: 'm',
            row: true,
            labelWidth: SECTION_LABEL_WIDTH,
            help: '型钢形心相对混凝土形心的横向偏置（m，可正可负）；0 = 形心重合。',
          }).element,
          kit.field({
            label: '偏置 z',
            control: offsetZ,
            unit: 'm',
            row: true,
            labelWidth: SECTION_LABEL_WIDTH,
            help: '型钢形心相对混凝土形心的竖向偏置（m，可正可负）；0 = 形心重合。',
          }).element,
        )
      }
      if (allowed.length === 0) {
        nodes.push(
          kit.note(
            'defs-part-no-material',
            `没有可用于 role=${role ?? 'part'} 的材料；请先在「定义 → 材料」新建（种类要匹配）。`,
            'error',
          ),
        )
      }
      card.body.append(...nodes)
      partsHost.append(card.element)
      partControls.push({
        select: materialSelect,
        fields,
        offset: offsetControl,
        rebarTotal,
        ...(descriptor.shape === 'I'
          ? {
              bottomLinked: bottomLinkedControl,
              bottomInputs: [...bottomInputs.values()],
            }
          : {}),
      })
    }
  }

  function renderOutline() {
    outlineBody.replaceChildren()
    const placeholder = () => {
      outlineBody.append(
        kit.element('div', 'defs-outline-placeholder', t('workbench.section.preview-placeholder')),
      )
    }
    const parts = draftPartsForPreview(draft)
    if (parts === undefined) {
      placeholder()
      return
    }
    const outline = sectionPartsOutline(parts)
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
    const svg = svgElement(doc, 'svg', {
      viewBox: `0 0 ${OUTLINE_VIEW.width} ${OUTLINE_VIEW.height}`,
      width: '100%',
      height: '100%',
      preserveAspectRatio: 'xMidYMid meet',
      'data-role': 'section-outline',
      class: 'defs-outline-svg',
    })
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
    outlineBody.append(svg)
  }

  function renderPreview(preview) {
    setFormSectionVisible(outlineBox, !solidMode && !cableMode)
    previewTitle.textContent = solidMode
      ? '体块截面'
      : cableMode
        ? '索截面（材料 + 面积）'
        : surfaceMode
          ? '面截面（只认厚度）'
          : '特性预览（parts 换算截面）'
    if (!solidMode && !cableMode) renderOutline()
    previewBody.replaceChildren()
    previewError.hidden = true
    previewError.textContent = ''
    if (preview?.ok === true) {
      for (const row of preview.rows) {
        const item = kit.element('span', 'defs-preview-row')
        item.textContent = `${row.label} ${row.text}${row.unit === '' || row.unit === undefined ? '' : ` ${row.unit}`}`
        item.title = `${row.label}${row.unit === undefined || row.unit === '' ? '' : `（${row.unit}）`}`
        item.dataset['key'] = row.key
        previewBody.append(item)
      }
      return
    }
    previewError.hidden = false
    previewError.textContent = preview?.message ?? '参数不完整，无法计算截面特性。'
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
    usageText.textContent = `被 ${usageCount(snapshot.usage, usageKind, currentId)} 根构件引用。`
  }

  function renderForm() {
    nameInput.setValue(draft.name)
    templateSelect.setValue(draft.template ?? '')
    surfaceThicknessInput.setValue(draft.thickness ?? '')
    surfacePrestrainXInput.setValue(draft.prestrainX ?? '')
    surfacePrestrainYInput.setValue(draft.prestrainY ?? '')
    cableAreaInput.setValue(draft.areaMm2 ?? '')
    // 参考材料下拉：留空 = 默认混凝土；其余按材料清单列（不按 role 过滤——
    // 参考材料只需要一个 E，明细见组合元数据说明）。
    compositeReference.setOptions([
      { value: '', label: '默认（混凝土 part 的材料）' },
      ...materialsOfSnapshot().map((material) => ({
        value: String(material.id),
        label: `${String(material.name ?? material.id)}（${materialKindLabel(material.kind)}）`,
      })),
    ])
    compositeReference.setValue(draft.composite?.referenceMaterialId ?? '')
    compositeCode.setValue(draft.composite?.code ?? '')
    compositeConfinement.setValue(draft.composite?.confinement ?? '')
    compositeSlip.setValue(draft.composite?.slip ?? '')
    renderParts()
    refresh()
  }

  function renderList() {
    const sections = snapshot === null ? [] : Array.isArray(snapshot[collectionKey]) ? snapshot[collectionKey] : []
    const materials = materialsOfSnapshot()
    renderDefinitionList(
      frame,
      sections,
      snapshot?.usage,
      usageKind,
      currentId,
      async (id) => {
        if (saving || id === currentId) return
        if (!(await confirmDiscard())) return
        frame.footerError.textContent = ''
        selectSection(id)
      },
      (section) => sectionLabelOf(section, materials),
      saving,
    )
  }

  function selectSection(id) {
    const sections = snapshot === null ? [] : Array.isArray(snapshot[collectionKey]) ? snapshot[collectionKey] : []
    const section = sections.find((item) => item?.id === id)
    if (section === undefined) return
    currentId = section.id
    draft = sectionDraftOf(section, category)
    dirty = false
    renderForm()
    renderList()
  }

  async function reload(selectId) {
    let result
    try {
      result = await source.definitions()
    } catch (error) {
      result = { ok: false, error: { code: 'read-failed', message: messageOf(error) } }
    }
    if (closed) return { ok: false, message: '对话框已关闭' }
    if (!result?.ok) {
      const message = result?.error?.message ?? '未知原因'
      frame.listNode.replaceChildren(
        kit.note('defs-list-error', `读取定义失败：${message}`, 'error'),
      )
      frame.footerError.textContent = `读取定义失败：${message}`
      return { ok: false, message }
    }
    snapshot = result.definitions
    renderList()
    if (selectId !== undefined) {
      selectSection(selectId)
      return { ok: true }
    }
    const sections = Array.isArray(snapshot?.[collectionKey]) ? snapshot[collectionKey] : []
    if (currentId !== null && sections.some((item) => item?.id === currentId)) {
      selectSection(currentId)
    } else if (sections.length > 0) {
      selectSection(sections[0].id)
    } else {
      currentId = null
      draft = blankSectionDraft(category)
      dirty = false
      renderForm()
    }
    return { ok: true }
  }

  async function reloadListOnly() {
    let result
    try {
      result = await source.definitions()
    } catch (error) {
      result = { ok: false, error: { code: 'read-failed', message: messageOf(error) } }
    }
    if (closed || saving) return
    if (!result?.ok) {
      frame.footerError.textContent = `读取定义失败：${result?.error?.message ?? '未知原因'}`
      return
    }
    snapshot = result.definitions
    renderList()
    // 外部文档变化时，已打开的材料下拉也必须拿到新清单（保持当前草稿值；
    // 被删掉的材料会由 `materialSelectionOptions` 标成“已缺失”）。
    if (cableMode || solidMode) {
      renderParts()
      refresh()
    }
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
    const payload = {
      action: currentId === null ? 'create' : 'update',
      ...(currentId === null ? {} : { id: currentId }),
      section: validation.values,
    }
    let result
    try {
      if (solidMode) {
        if (typeof source.saveSolidSection !== 'function') {
          saving = false
          frame.footerError.textContent =
            '当前宿主没有提供体块截面编辑接口（缺 /api/struct/definitions/solid-section）。' +
            '体块截面只有材料引用，请先在宿主桥接 saveSolidSection 后再保存。'
          refresh()
          return false
        }
        result = await source.saveSolidSection(payload)
      } else {
        result = await source.saveSection(payload, category)
      }
    } catch (error) {
      result = { ok: false, error: { code: 'save-failed', message: messageOf(error), field: 'section' } }
    }
    if (!result?.ok) {
      saving = false
      frame.footerError.textContent = result?.error?.message ?? '保存失败，但服务端没有给出原因。'
      refresh()
      return false
    }
    currentId = result.id
    dirty = false
    // 保存句柄期间保持 saving=true，避免 reload 途中被再次编辑或切换。
    const loaded = await reload(result.id)
    if (closed) {
      saving = false
      return false
    }
    saving = false
    if (!loaded.ok) {
      frame.footerError.textContent = `已保存，但读取定义失败：${loaded.message}`
      refresh()
      return false
    }
    frame.footerError.textContent = ''
    refresh()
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
      if (solidMode && typeof source.saveSolidSection === 'function') {
        result = await source.saveSolidSection({ action: 'delete', id: currentId })
      } else {
        result = await source.saveSection({ action: 'delete', id: currentId }, category)
      }
    } catch (error) {
      result = { ok: false, error: { code: 'delete-failed', message: messageOf(error), field: 'id' } }
    }
    if (!result?.ok) {
      saving = false
      frame.footerError.textContent = result?.error?.message ?? '删除失败，但服务端没有给出原因。'
      refresh()
      return
    }
    dirty = false
    currentId = null
    const loaded = await reload()
    if (closed) {
      saving = false
      return
    }
    saving = false
    if (!loaded.ok) {
      frame.footerError.textContent = `已删除，但读取定义失败：${loaded.message}`
      refresh()
      return
    }
    frame.footerError.textContent = ''
    refresh()
    api.setStatus?.(`已删除截面 ${name}（Ctrl+Z 撤销）`)
  }

  async function openLibraryPicker() {
    if (saving) return
    if (!canImportFromLibrary) {
      frame.footerError.textContent = '当前截面类别不支持从库导入。'
      return
    }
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
    confirmImport.setDisabled(frame.locked)
    if (frame.locked) confirmImport.element.title = frame.lockReason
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
    if (!result?.ok) {
      saving = false
      frame.footerError.textContent = result?.error?.message ?? '导入失败，但服务端没有给出原因。'
      refresh()
      return
    }
    importArea.replaceChildren()
    const loaded = await reload(result.id)
    if (closed) {
      saving = false
      return
    }
    saving = false
    if (!loaded.ok) {
      frame.footerError.textContent = `已导入，但读取定义失败：${loaded.message}`
      refresh()
      return
    }
    frame.footerError.textContent = ''
    refresh()
    api.setStatus?.(`已从库导入截面 #${result.id}（Ctrl+Z 撤销）`)
  }

  /* ── 初始化 ───────────────────────────────────────────── */

  renderForm()
  frame.listNode.append(kit.note('defs-list-loading', '正在读取定义…', 'muted'))

  disposeDocumentChanged = onDocumentChanged(source, () => {
    if (closed || saving) return
    void (dirty ? reloadListOnly() : reload())
  })

  void (async () => {
    // 索 / 体块不画轮廓，不需要（也不该等待）截面形状注册表；注册表加载
    // 失败时不能报成"截面形状注册表不可用"误导用户。
    if (!solidMode && !cableMode) {
      try {
        await prepareSectionShapes(options.shapes ?? loadSectionShapesFromVendor)
      } catch (error) {
        if (!closed) frame.footerError.textContent = `截面形状注册表不可用：${messageOf(error)}`
      }
      if (closed) return
    }
    try {
      const loaded = await reload()
      if (closed) return
      if (!loaded.ok) return
      // 注册表就绪后重画一次：派生量 / 轮廓从"未加载"变为可用。
      if (!closed) refresh()
      if (options.openLibrary === true && canImportFromLibrary && !closed) await openLibraryPicker()
    } catch (error) {
      if (closed) return
      const message = messageOf(error)
      frame.footerError.textContent = `读取定义失败：${message}`
      frame.listNode.replaceChildren(
        kit.note('defs-list-error', `读取定义失败：${message}`, 'error'),
      )
    }
  })()

  return frame.handle
}

/* ─────────────────────────── 宿主数据源 ─────────────────────────── */

/** 找到定义编辑用的数据源（`api.structWorkbench` 优先，其次 `api.structAnalysis`）。 */
function resolveSource(api, options) {
  const candidates = [options.source, api.structWorkbench, api.structAnalysis]
  for (const candidate of candidates) {
    if (candidate === null || candidate === undefined) continue
    if (typeof candidate === 'object' || typeof candidate === 'function') return candidate
  }
  return undefined
}
