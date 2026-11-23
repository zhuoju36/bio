/**
 * 结构插件的设置分区（本地界面部分）。
 *
 * 变形放大、原始构架显隐、荷载显示、结果视图都属于**结构视图**的偏好，
 * 因此归结构插件自己。插件配置参数不在这里——那些由后端 schema 派生，
 * 见 ADR-0013。
 */
import { store } from './store.js'

/** 可切换的结果视图；顺序与视口里的 VIEW_LABEL 一致。 */
const VIEW_OPTIONS = [
  ['deformation', '变形'],
  ['moment', '弯矩 M'],
  ['shear', '剪力 V'],
  ['axial', '轴力 N'],
  ['stress', '应力 / 利用率'],
]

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

    const gravity = toggle('显示自重箭头（体积力，按相对重量）')
    gravity.input.checked = store.showGravity
    gravity.input.addEventListener('change', () => store.setShowGravity(gravity.input.checked))

    // ── 结果视图 ─────────────────────────────────────────
    const viewSelect = document.createElement('select')
    for (const [value, text] of VIEW_OPTIONS) {
      const option = document.createElement('option')
      option.value = value
      option.textContent = text
      viewSelect.append(option)
    }
    viewSelect.value = store.resultView
    viewSelect.addEventListener('change', () => store.setResultView(viewSelect.value))
    const view = field('结果视图', viewSelect)

    container.append(scale.label, ghost.row, loads.row, gravity.row, view.label)

    const unsubscribe = store.subscribe(() => {
      syncScaleLabel()
      if (scaleInput.value !== String(store.scale)) scaleInput.value = String(store.scale)
      if (ghost.input.checked !== store.showUndeformed) ghost.input.checked = store.showUndeformed
      if (loads.input.checked !== store.showLoads) loads.input.checked = store.showLoads
      if (gravity.input.checked !== store.showGravity) gravity.input.checked = store.showGravity
      if (viewSelect.value !== store.resultView) viewSelect.value = store.resultView
    })
    return () => unsubscribe()
  },
}
