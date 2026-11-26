/**
 * 结构插件的设置分区（本地界面部分）。
 *
 * 显示模式、原始构架显隐、荷载/标签/支座/网格开关、结果视图都属于
 * **结构视图**的偏好，因此归结构插件自己。偏好经 `store` 落到
 * `localStorage`（见 `persist.js`）；插件配置参数不在这里——那些由后端
 * schema 派生，见 ADR-0013。
 *
 * 变形放大与变形着色**不在**这里（P72 用户裁决）：两者移入结果页 Ribbon
 * 「变形与模态」组（order 13/14），与振型/阶次相邻。保留设置分区里的旧控件
 * 会形成双入口、两处状态可能不同步——所以直接删除，而不是留一个"快捷方式"。
 */
import { t } from './i18n.js'
import { RESULT_FORCE_VIEWS } from './loads.js'
import { POINTER_PROFILES } from './pointer-profile.js'
import { store } from './store.js'

/**
 * 可切换的结果视图；顺序与 Ribbon / 视口一致。
 *
 * 第二列是 **i18n key**（不是文案）：设置分区会随语言重新渲染，文案必须在
 * render 时用 `t()` 现取，不能冻结在模块加载那一刻。第一项「原始模型」与
 * 功能区 `struct.result.none` 同一语义，但下拉里多一句"不显示结果"，让
 * 用户知道切过去不是"结果丢了"。
 *
 * 内力视图的名称与顺序直接取自 `loads.js` 的 `RESULT_FORCE_VIEWS`（对象键
 * 按插入顺序枚举）——设置下拉、Ribbon 按钮、视口图例不能各写一份文案，
 * 否则"弯矩 M_y"在三个地方会出现三种写法。
 */
const VIEW_OPTIONS = [
  ['none', 'struct.settings.resultView.none'],
  ['deformation', 'struct.viewport.view.deformation'],
  ...Object.entries(RESULT_FORCE_VIEWS).map(([view]) => [view, `struct.result.${view}`]),
  ['stress', 'struct.viewport.view.stress'],
  ['mode', 'struct.viewport.view.mode'],
]

/**
 * 显示模式选项。`wire` 在前：默认值与用户裁决一致，打开设置第一眼看到
 * 的就是"点线（默认）"。
 */
const DISPLAY_MODE_OPTIONS = [
  ['wire', '点线（默认，适合大模型）'],
  ['solid', '实体（按真实截面尺寸）'],
]

/**
 * 鼠标 profile 选项：文案写清"左键做什么"，因为这一项会把整个左键手感换掉。
 * 顺序与 `POINTER_PROFILES` 一致（rhino 在前 = 默认）。
 */
const POINTER_PROFILE_LABELS = {
  rhino: 'Rhino 习惯（左键拖=框选，右键拖=旋转）',
  sap: '旧方案（左键拖=旋转，右键=菜单）',
}
const POINTER_PROFILE_OPTIONS = POINTER_PROFILES.map((value) => [value, POINTER_PROFILE_LABELS[value]])

/** 一行的文字块（标题 + 可选说明）。 */
function rowText(labelText, description) {
  const text = document.createElement('div')
  text.className = 'bio-settings-row-text'
  const label = document.createElement('div')
  label.className = 'bio-settings-row-label'
  label.textContent = labelText
  text.append(label)
  if (description !== undefined) {
    const desc = document.createElement('div')
    desc.className = 'bio-settings-row-desc'
    desc.textContent = description
    text.append(desc)
  }
  return text
}

/** 控件槽（右对齐）。 */
function rowControl(control) {
  const wrap = document.createElement('div')
  wrap.className = 'bio-settings-row-control'
  wrap.append(control)
  return wrap
}

/** 一行下拉：标题 + 说明在左，控件在右。 */
function selectRow(labelText, description, control) {
  const row = document.createElement('div')
  row.className = 'bio-settings-row'
  row.append(rowText(labelText, description), rowControl(control))
  return row
}

/** 一行开关：整行是 `<label>`，点标题也能勾选。 */
function toggleRow(labelText, description, input) {
  const row = document.createElement('label')
  row.className = 'bio-settings-row'
  row.append(rowText(labelText, description), rowControl(input))
  return row
}

/** 只造复选框；标题与说明由行提供（同一个标题不会出现两次）。 */
function toggle() {
  const input = document.createElement('input')
  input.type = 'checkbox'
  return { input }
}

/** 显示相关的设置。 */
export const displaySettings = {
  id: 'bio.display',
  title: '显示',
  description: '只影响本地视图，不改变模型。',
  order: 10,
  group: 'interface',
  icon: '◐',
  render(container) {
    // ── 显示模式 ─────────────────────────────────────────
    const modeSelect = document.createElement('select')
    for (const [value, text] of DISPLAY_MODE_OPTIONS) {
      const option = document.createElement('option')
      option.value = value
      option.textContent = text
      modeSelect.append(option)
    }
    modeSelect.value = store.displayMode
    modeSelect.title = 'M 切换显示模式。切到实体不改变荷载/标签/支座开关。'
    modeSelect.addEventListener('change', () => store.setDisplayMode(modeSelect.value))
    const mode = selectRow('显示模式（快捷键 M）', t('struct.settings.modeHelp'), modeSelect)

    // ── 鼠标交互 profile ─────────────────────────────────
    // 这是"手感"级开关：rhino 把左键完全让给拾取/框选，sap 保留旧的左键旋转。
    const pointerSelect = document.createElement('select')
    for (const [value, text] of POINTER_PROFILE_OPTIONS) {
      const option = document.createElement('option')
      option.value = value
      option.textContent = text
      pointerSelect.append(option)
    }
    pointerSelect.value = store.pointerProfile
    pointerSelect.title =
      'Rhino 习惯：左键点击拾取、左键拖拽框选、右键拖旋转（Shift 平移 / Ctrl 缩放）。' +
      '旧方案：左键拖旋转、右键弹菜单。'
    pointerSelect.addEventListener('change', () => store.setPointerProfile(pointerSelect.value))
    const pointer = selectRow('鼠标习惯', t('struct.settings.pointerHelp'), pointerSelect)

    // ── 原始构架 / 荷载 / 自重 ───────────────────────────
    const ghost = toggle()
    ghost.input.checked = store.showUndeformed
    ghost.input.addEventListener('change', () => store.setShowUndeformed(ghost.input.checked))

    const loads = toggle()
    loads.input.checked = store.showLoads
    loads.input.addEventListener('change', () => store.setShowLoads(loads.input.checked))

    const labels = toggle()
    labels.input.checked = store.showLabels
    labels.input.addEventListener('change', () => store.setShowLabels(labels.input.checked))

    const supports = toggle()
    supports.input.checked = store.showSupports
    supports.input.addEventListener('change', () => store.setShowSupports(supports.input.checked))

    const grid = toggle()
    grid.input.checked = store.showGrid
    grid.input.addEventListener('change', () => store.setShowGrid(grid.input.checked))

    const gravity = toggle()
    gravity.input.checked = store.showGravity
    gravity.input.addEventListener('change', () => store.setShowGravity(gravity.input.checked))

    // ── 结果视图 ─────────────────────────────────────────
    const viewSelect = document.createElement('select')
    for (const [value, key] of VIEW_OPTIONS) {
      const option = document.createElement('option')
      option.value = value
      // key 在 render 时现取文案：设置分区随语言重渲染，不能冻结成常量。
      option.textContent = t(key)
      viewSelect.append(option)
    }
    viewSelect.value = store.resultView
    viewSelect.addEventListener('change', () => store.setResultView(viewSelect.value))
    const view = selectRow('结果视图', t('struct.settings.resultViewHelp'), viewSelect)

    const rows = document.createElement('div')
    rows.className = 'bio-settings-rows'
    rows.append(
      mode,
      pointer,
      toggleRow('显示工作平面网格', t('struct.settings.gridHelp'), grid.input),
      toggleRow('显示原始构形（与变形图叠加）', t('struct.settings.undeformedHelp'), ghost.input),
      toggleRow(
        '显示荷载箭头（集中力 / 均布 / 面荷载）',
        t('struct.settings.loadsHelp'),
        loads.input,
      ),
      toggleRow('显示信息标签（集中力数值等）', t('struct.settings.labelsHelp'), labels.input),
      toggleRow('显示支座符号', t('struct.settings.supportsHelp'), supports.input),
      toggleRow(
        '显示自重箭头（体积力，按相对重量）',
        t('struct.settings.gravityHelp'),
        gravity.input,
      ),
      view,
    )
    const card = document.createElement('div')
    card.className = 'bio-settings-card'
    card.append(rows)
    container.append(card)

    const unsubscribe = store.subscribe(() => {
      if (ghost.input.checked !== store.showUndeformed) ghost.input.checked = store.showUndeformed
      if (loads.input.checked !== store.showLoads) loads.input.checked = store.showLoads
      if (labels.input.checked !== store.showLabels) labels.input.checked = store.showLabels
      if (supports.input.checked !== store.showSupports) supports.input.checked = store.showSupports
      if (grid.input.checked !== store.showGrid) grid.input.checked = store.showGrid
      if (gravity.input.checked !== store.showGravity) gravity.input.checked = store.showGravity
      if (modeSelect.value !== store.displayMode) modeSelect.value = store.displayMode
      if (pointerSelect.value !== store.pointerProfile) pointerSelect.value = store.pointerProfile
      if (viewSelect.value !== store.resultView) viewSelect.value = store.resultView
    })
    return () => unsubscribe()
  },
}
