/**
 * 对象捕捉的**状态栏入口**（2026-12-05 用户裁决）。
 *
 * 为什么从「建模」页的 ribbon 按钮组挪到这里：
 *  - 捕捉是"随时会改的手感"，但不需要和绘制命令抢同一排按钮；
 *  - 「建模」页只剩这一组按钮，干脆整页撤掉（绘制命令分别在各专业页签里）；
 *  - 状态栏按钮 + 上拉菜单是 CAD 的常规位置：不占功能区宽度，点开才看到细节。
 *
 * 交互：状态栏按钮显示"捕捉 开/关"，点击在按钮上方弹出上拉菜单；菜单里
 * 直接改 store（与设置页「对象捕捉」写同一批字段），Esc/点外部关闭。
 *
 * ## Esc 的语义（用户裁决）
 *
 * Esc **不关闭底部栏**，只取消当前操作/关闭对话框；菜单是临时浮层，Esc 关它
 * 属于"取消当前操作"，与底部栏无关。
 */

import { t } from './i18n.js'
import { SNAP_GEOMETRY_KINDS, SNAP_GRID_SPACINGS, SNAP_RADIUS_PRESETS } from './snap-source.js'

/** 状态项 id（稳定，注册表用）。 */
export const SNAP_STATUS_ID = 'struct.snap.status'

/**
 * 状态按钮的 `data-command`。
 *
 * 沿用 ribbon 时代的命令 id：既有验收脚本/选择器（`[data-command=
 * "struct.model.snap"]`）继续命中，不需要为一处 UI 迁移改一批脚本。
 */
export const SNAP_STATUS_COMMAND_ID = 'struct.model.snap'

const MENU_CLASS = 'bio-snap-menu'
const MENU_ROW_CLASS = 'bio-snap-menu-row'

/**
 * 菜单样式：**一次注入**（`api.injectStylesOnce`），不在元素上写内联样式。
 *
 * 位置是唯一需要动态写的值：用 CSS 变量传 left/top（`style.setProperty`），
 * 而不是 `style.left = ...`——设计令牌检查禁止内联样式属性赋值。
 */
const SNAP_MENU_STYLES_ID = 'bio-plugin-struct.snap-menu'
const SNAP_MENU_STYLES = `
.bio-snap-menu {
  position: fixed;
  z-index: 60;
  left: var(--snap-menu-left, 8px);
  top: var(--snap-menu-top, 8px);
  min-width: 216px;
  box-sizing: border-box;
  padding: 6px;
  background: var(--bio-panel);
  color: var(--bio-text);
  border: 1px solid var(--bio-line);
  border-radius: var(--bio-radius-sm);
  box-shadow: var(--bio-shadow-strong);
  font: var(--bio-font-sm)/1.5 system-ui, -apple-system, "Segoe UI", sans-serif;
}
.bio-snap-menu-row {
  display: flex;
  align-items: center;
  gap: var(--bio-space-2);
  padding: 3px 4px;
  cursor: pointer;
}
.bio-snap-menu input[type="checkbox"] { accent-color: var(--bio-accent); margin: 0; }
.bio-snap-menu-kinds-title {
  margin: 4px 4px 2px;
  color: var(--bio-muted);
  font-size: var(--bio-font-xs);
}
.bio-snap-menu-radius { margin-top: 2px; }
.bio-snap-menu-select {
  margin-left: auto;
  height: 24px;
  border: 1px solid var(--bio-line);
  border-radius: var(--bio-radius-sm);
  background: var(--bio-field);
  color: var(--bio-text);
}
`

/** 懒注入菜单样式；旧宿主没有 `injectStylesOnce` 时只失去外观，功能不变。 */
function ensureMenuStyles(api, doc) {
  if (doc === null || doc === undefined) return
  const inject = api?.injectStylesOnce
  if (typeof inject !== 'function') return
  try {
    inject(SNAP_MENU_STYLES_ID, SNAP_MENU_STYLES, { doc })
  } catch (error) {
    console.warn('[bio-plugin-struct] 捕捉菜单样式注入失败', error)
  }
}

/** 状态栏文案（纯函数，便于测试）。 */
export function snapStatusText(store) {
  return t(store?.snapEnabled === true ? 'struct.status.snap.on' : 'struct.status.snap.off')
}

/** 菜单要展示的 store 快照（纯函数，便于测试）。 */
export function snapMenuSnapshot(store) {
  const kinds = Array.isArray(store?.snapKinds) ? store.snapKinds : [...SNAP_GEOMETRY_KINDS]
  return {
    enabled: store?.snapEnabled === true,
    grid: store?.snapGrid === true,
    gridSpacing: typeof store?.snapGridSpacing === 'number' ? store.snapGridSpacing : 1,
    radius: typeof store?.snapRadius === 'number' ? store.snapRadius : 10,
    kinds: SNAP_GEOMETRY_KINDS.filter((kind) => kinds.includes(kind)),
  }
}

function element(doc, tag, className, text) {
  const node = doc.createElement(tag)
  if (className !== '') node.className = className
  if (text !== undefined && text !== '') node.textContent = text
  return node
}

const LABEL_KEYS = Object.freeze({
  endpoint: 'struct.model.snap.endpoint',
  intersection: 'struct.model.snap.intersection',
  node: 'struct.model.snap.node',
  quadrant: 'struct.model.snap.quadrant',
  center: 'struct.model.snap.center',
  midpoint: 'struct.model.snap.midpoint',
})

/**
 * 创建状态项。
 *
 * @param {object} options
 * @param {object} options.store struct store（snap* 字段与 setter）
 * @param {object} [options.api] 客户端 facade（可选，只用于兼容旧宿主）
 * @returns {{ item: object, close(): void, isOpen(): boolean, dispose(): void }}
 */
export function createSnapStatusItem({ store, api = null } = {}) {
  const docOf = () => (typeof document === 'undefined' ? null : document)
  let menu = null
  let anchor = null
  let cleanup = null

  const close = () => {
    if (menu === null) return
    cleanup?.()
    cleanup = null
    menu.remove()
    menu = null
    anchor = null
  }

  const applyStore = () => {
    if (menu === null) return
    // 菜单打开期间 store 被别处（设置页/视口快捷操作）改掉时，重绘菜单行。
    const state = snapMenuSnapshot(store)
    for (const input of menu.querySelectorAll('[data-snap-toggle]')) {
      input.checked = state[input.dataset.snapToggle] === true
    }
    for (const input of menu.querySelectorAll('[data-snap-kind]')) {
      input.checked = state.kinds.includes(input.dataset.snapKind)
    }
    const select = menu.querySelector('[data-snap-radius]')
    if (select !== null) select.value = String(state.radius)
    const spacingSelect = menu.querySelector('[data-snap-grid-spacing]')
    if (spacingSelect !== null) spacingSelect.value = String(state.gridSpacing)
  }

  const buildMenu = (doc) => {
    const box = element(doc, 'div', MENU_CLASS)
    box.setAttribute('role', 'dialog')
    box.setAttribute('aria-label', t('struct.model.snap'))

    const row = (labelText, control) => {
      const label = element(doc, 'label', MENU_ROW_CLASS)
      label.append(control, doc.createTextNode(labelText))
      box.append(label)
      return label
    }

    const checkbox = (dataset) => {
      const input = doc.createElement('input')
      input.type = 'checkbox'
      input.setAttribute('data-snap-toggle', dataset)
      return input
    }

    const enabled = checkbox('enabled')
    enabled.addEventListener('change', () => {
      store.setSnapEnabled?.(enabled.checked)
      applyStore()
    })
    row(t('struct.model.snap'), enabled)

    const grid = checkbox('grid')
    grid.addEventListener('change', () => {
      store.setSnapGrid?.(grid.checked)
      applyStore()
    })
    row(t('struct.model.snap.grid'), grid)

    const spacingRow = element(doc, 'label', `${MENU_ROW_CLASS} bio-snap-menu-radius`)
    const spacingLabel = element(doc, 'span', '', t('struct.settings.snapGridSpacing'))
    const spacingSelect = doc.createElement('select')
    spacingSelect.setAttribute('data-snap-grid-spacing', '')
    spacingSelect.className = 'bio-snap-menu-select'
    for (const value of SNAP_GRID_SPACINGS) {
      const option = doc.createElement('option')
      option.value = String(value)
      option.textContent = `${String(value)} m`
      spacingSelect.append(option)
    }
    spacingSelect.addEventListener('change', () => {
      store.setSnapGridSpacing?.(Number(spacingSelect.value))
      applyStore()
    })
    spacingRow.append(spacingLabel, spacingSelect)
    box.append(spacingRow)

    box.append(element(doc, 'div', 'bio-snap-menu-kinds-title', t('struct.model.snap.kinds')))
    for (const kind of SNAP_GEOMETRY_KINDS) {
      const input = doc.createElement('input')
      input.type = 'checkbox'
      input.setAttribute('data-snap-kind', kind)
      input.addEventListener('change', () => {
        store.setSnapKind?.(kind, input.checked)
        applyStore()
      })
      row(t(LABEL_KEYS[kind] ?? kind), input)
    }

    const radiusRow = element(doc, 'label', `${MENU_ROW_CLASS} bio-snap-menu-radius`)
    // 选择器的选中值就是半径本身，标签只写"半径"。
    const radiusLabel = element(doc, 'span', '', t('struct.model.snap.radiusLabel'))
    const select = doc.createElement('select')
    select.setAttribute('data-snap-radius', '')
    select.className = 'bio-snap-menu-select'
    const presets = SNAP_RADIUS_PRESETS.includes(store.snapRadius)
      ? [...SNAP_RADIUS_PRESETS]
      : [...SNAP_RADIUS_PRESETS, store.snapRadius].sort((left, right) => left - right)
    for (const value of presets) {
      const option = doc.createElement('option')
      option.value = String(value)
      option.textContent = `${String(value)} px`
      select.append(option)
    }
    select.addEventListener('change', () => {
      store.setSnapRadius?.(Number(select.value))
      applyStore()
    })
    radiusRow.append(radiusLabel, select)
    box.append(radiusRow)
    return box
  }

  const open = (doc, button) => {
    ensureMenuStyles(api, doc)
    menu = buildMenu(doc)
    anchor = button
    // `applyStore()` 依赖 `menu` 已赋值；buildMenu 内部调用时 menu 还是 null。
    applyStore()
    doc.body.append(menu)
    const rect = button.getBoundingClientRect()
    const menuRect = menu.getBoundingClientRect()
    // 上拉：菜单底边贴在按钮上方 4px；左右对齐后夹在视口内。
    const left = Math.min(
      Math.max(8, rect.left),
      Math.max(8, doc.defaultView?.innerWidth ? doc.defaultView.innerWidth - menuRect.width - 8 : rect.left),
    )
    menu.style.setProperty('--snap-menu-left', `${left}px`)
    menu.style.setProperty('--snap-menu-top', `${Math.max(8, rect.top - menuRect.height - 4)}px`)

    const onPointerDown = (event) => {
      const target = event.target
      if (menu !== null && !menu.contains(target) && !button.contains(target)) close()
    }
    const onKeyDown = (event) => {
      if (event.key !== 'Escape') return
      event.preventDefault?.()
      event.stopPropagation?.()
      close()
    }
    const onResize = () => close()
    const unsubscribeStore = typeof store.subscribe === 'function' ? store.subscribe(() => applyStore()) : null
    doc.addEventListener('pointerdown', onPointerDown, true)
    doc.addEventListener('keydown', onKeyDown, true)
    doc.defaultView?.addEventListener?.('resize', onResize)
    cleanup = () => {
      unsubscribeStore?.()
      doc.removeEventListener('pointerdown', onPointerDown, true)
      doc.removeEventListener('keydown', onKeyDown, true)
      doc.defaultView?.removeEventListener?.('resize', onResize)
    }
  }

  const toggle = () => {
    const doc = docOf()
    if (doc === null) return
    if (menu !== null) {
      close()
      return
    }
    const button = doc.querySelector(`[data-command="${SNAP_STATUS_COMMAND_ID}"]`)
    if (button === null) return
    open(doc, button)
  }

  const item = {
    id: SNAP_STATUS_ID,
    commandId: SNAP_STATUS_COMMAND_ID,
    // 放在常驻项区、靠近右侧的显示类开关；模型锁/单位等 leading 项不受影响。
    order: 40,
    text: () => snapStatusText(store),
    title: () => t('struct.status.snap.title'),
    onClick: toggle,
  }

  return { item, close, isOpen: () => menu !== null, dispose: close, api }
}
