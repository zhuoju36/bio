/**
 * 结构插件的设置分区（本地界面部分）。
 *
 * 变形放大、显示模式、原始构架显隐、荷载/标签/支座/网格开关、结果视图
 * 都属于**结构视图**的偏好，因此归结构插件自己。偏好经 `store` 落到
 * `localStorage`（见 `persist.js`）；插件配置参数不在这里——那些由后端
 * schema 派生，见 ADR-0013。
 */
import { CONTOUR_MODES } from './deformation-contour.js'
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

/** 一行带标题的控件（标题在前、控件在后）。 */
function field(labelText, control) {
  const label = document.createElement('label')
  label.className = 'bio-config-field'
  const caption = document.createElement('span')
  caption.className = 'bio-config-label'
  caption.textContent = labelText
  label.append(caption, control)
  return { label, caption, control }
}

/** 一行复选框。 */
function toggle(labelText) {
  const row = document.createElement('label')
  row.className = 'bio-config-toggle'
  const input = document.createElement('input')
  input.type = 'checkbox'
  const text = document.createElement('span')
  text.textContent = labelText
  row.append(input, text)
  return { row, input }
}

/** 显示相关的设置。 */
export const displaySettings = {
  id: 'bio.display',
  title: '显示',
  description: '只影响本地视图，不改变模型。',
  order: 10,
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
    const mode = field('显示模式（快捷键 M）', modeSelect)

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
    const pointer = field('鼠标习惯', pointerSelect)

    // ── 变形放大 ─────────────────────────────────────────
    const scaleInput = document.createElement('input')
    scaleInput.type = 'range'
    scaleInput.min = '0'
    scaleInput.max = '600'
    scaleInput.step = '10'
    scaleInput.value = String(store.scale)
    const scale = field('变形放大', scaleInput)
    const syncScaleLabel = () => {
      scale.caption.innerHTML = `变形放大 <b style="color:#d8e2ec">${store.scale}×</b>`
    }
    syncScaleLabel()
    scaleInput.addEventListener('input', () => store.setScale(scaleInput.value))

    // ── 原始构架 / 荷载 / 自重 ───────────────────────────
    const ghost = toggle('显示原始构形（与变形图叠加）')
    ghost.input.checked = store.showUndeformed
    ghost.input.addEventListener('change', () => store.setShowUndeformed(ghost.input.checked))

    const loads = toggle('显示荷载箭头（集中力 / 均布 / 面荷载）')
    loads.input.checked = store.showLoads
    loads.input.addEventListener('change', () => store.setShowLoads(loads.input.checked))

    const labels = toggle('显示信息标签（集中力数值等）')
    labels.input.checked = store.showLabels
    labels.input.addEventListener('change', () => store.setShowLabels(labels.input.checked))

    const supports = toggle('显示支座符号')
    supports.input.checked = store.showSupports
    supports.input.addEventListener('change', () => store.setShowSupports(supports.input.checked))

    const grid = toggle('显示工作平面网格')
    grid.input.checked = store.showGrid
    grid.input.addEventListener('change', () => store.setShowGrid(grid.input.checked))

    const gravity = toggle('显示自重箭头（体积力，按相对重量）')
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
    const view = field('结果视图', viewSelect)

    // ── 变形着色 ────────────────────────────────────────
    // 只在「视图 = 变形」时生效：幅值（顺序色阶）或某一位移分量（对称范围
    // + 发散色阶）。选项文案与视口图例同源（`CONTOUR_MODES`）。
    const contourSelect = document.createElement('select')
    for (const option of CONTOUR_MODES) {
      const item = document.createElement('option')
      item.value = option.id
      // 选项文案从词条读：`CONTOUR_MODES` 只存 key，切语言后会重新渲染设置分区。
      item.textContent = t(option.menuKey)
      contourSelect.append(item)
    }
    contourSelect.value = store.deformationContour
    contourSelect.title = '变形视图按合位移 |u| 或某一位移分量着色（分量取对称范围，负蓝 / 0 中性 / 正红）'
    contourSelect.addEventListener('change', () =>
      store.setDeformationContour(contourSelect.value),
    )
    const contour = field('变形着色（视图 = 变形）', contourSelect)

    container.append(
      mode.label,
      pointer.label,
      grid.row,
      ghost.row,
      loads.row,
      labels.row,
      supports.row,
      gravity.row,
      scale.label,
      view.label,
      contour.label,
    )

    const unsubscribe = store.subscribe(() => {
      syncScaleLabel()
      if (scaleInput.value !== String(store.scale)) scaleInput.value = String(store.scale)
      if (ghost.input.checked !== store.showUndeformed) ghost.input.checked = store.showUndeformed
      if (loads.input.checked !== store.showLoads) loads.input.checked = store.showLoads
      if (labels.input.checked !== store.showLabels) labels.input.checked = store.showLabels
      if (supports.input.checked !== store.showSupports) supports.input.checked = store.showSupports
      if (grid.input.checked !== store.showGrid) grid.input.checked = store.showGrid
      if (gravity.input.checked !== store.showGravity) gravity.input.checked = store.showGravity
      if (modeSelect.value !== store.displayMode) modeSelect.value = store.displayMode
      if (pointerSelect.value !== store.pointerProfile) pointerSelect.value = store.pointerProfile
      if (viewSelect.value !== store.resultView) viewSelect.value = store.resultView
      if (contourSelect.value !== store.deformationContour) {
        contourSelect.value = store.deformationContour
      }
    })
    return () => unsubscribe()
  },
}
