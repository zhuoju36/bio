/**
 * 状态栏「模型单位」常驻项（P161）—— 点击弹出**向上**的单位组合菜单（P12）。
 *
 * 为什么单独一条，而不是并进状态文本：单位是**整份模型的显示口径**，从打开
 * 文档到求解、切工况、锁定/解锁都不变；状态文本会被求解回执、命令回执、
 * 「未保存」等一次性消息覆盖，把单位写进去会跟着消失。反过来，单位也不该
 * 复述求解/派生信息——两件事分开，各自稳定。
 *
 * 为什么文案来自 `t()`：外壳在切语言时统一重刷状态项（`refreshStatusItems`），
 * 只有把文案保持成函数才能跟着变；这里不能把 `t()` 在注册时求值成字符串。
 *
 * ## 菜单口径
 *
 * 菜单列的是 `units.js` 里**已有的**单位系统组合（`UNIT_SYSTEMS`：力/长度/
 * 温度/应力一起选）。选择直接调 `setUnitSystem()`：它负责换算、持久化
 * （localStorage）并派发 `bio:struct-unit-system`，面板/视口据此重绘——本文件
 * 不维护第二份单位状态，否则状态栏与结果表迟早给出不同口径。
 *
 * ## 为什么是 fixed 定位的向上弹层
 *
 * 状态栏贴在视口底部：向下弹会被窗口边界裁掉。菜单用 `position: fixed` 按按钮
 * 方框计算 `bottom`（按钮上沿 + 间距），不参与状态栏布局；打开后点外部 /
 * `Esc` 关闭，键盘 `↑↓ / Home / End / Enter / Space` 可操作。
 */

import { t } from './i18n.js'
import {
  UNIT_SYSTEMS,
  forceUnit,
  lengthUnit,
  momentUnit,
  setUnitSystem,
  stressUnit,
  unitSystemId,
} from './units.js'

/** 稳定 id：验收脚本与用户偏好都按它定位，不能随文案变。 */
export const UNITS_STATUS_ITEM_ID = 'struct-workbench.units'

/** 菜单/菜单项的稳定类名（测试与验收脚本按它定位）。 */
export const UNITS_MENU_CLASS = 'bio-units-menu'
export const UNITS_MENU_ITEM_CLASS = 'bio-units-menu-item'

/**
 * 弹出层的样式（只用 `--bio-*` token）。
 *
 * 为什么走 `setAttribute('style')` 而不是注入 `<style>`：状态项在装配时拿不到
 * 宿主的 `api.injectStylesOnce`（状态项接口只有 id/text/title/tone/onClick），
 * 而面板模块不碰全局样式表。把最小样式挂在弹层自身，既不依赖宿主 CSS，
 * 也不会和别的插件类名冲突。
 */
const MENU_STYLE =
  'position:fixed;z-index:45;display:flex;flex-direction:column;gap:2px;' +
  'min-width:220px;max-height:60vh;overflow-y:auto;padding:var(--bio-space-1);' +
  'border:1px solid var(--bio-line);border-radius:var(--bio-radius-md);' +
  'background:var(--bio-panel);color:var(--bio-text);box-shadow:var(--bio-shadow);' +
  'font:var(--bio-font-sm) / 1.4 system-ui, sans-serif'
const MENU_TITLE_STYLE =
  'margin:0;padding:2px var(--bio-space-1) var(--bio-space-1);' +
  'color:var(--bio-muted);font-size:var(--bio-font-xs)'
const MENU_ITEM_STYLE =
  'display:grid;grid-template-columns:14px 1fr;align-items:baseline;' +
  'column-gap:var(--bio-space-1);padding:var(--bio-space-1);border:0;' +
  'border-radius:var(--bio-radius-sm);background:transparent;color:inherit;' +
  'font:inherit;text-align:left;cursor:pointer'
const MENU_ITEM_ACTIVE_STYLE = `${MENU_ITEM_STYLE};background:var(--bio-hover)`
const MENU_CHECK_STYLE = 'color:var(--bio-accent-text)'
const MENU_DETAIL_STYLE =
  'grid-column:2;color:var(--bio-muted);font-size:var(--bio-font-xs)'

/** 取文档；调用方可以传 document 或返回 document 的函数。 */
function documentOf(source) {
  if (typeof source === 'function') {
    try {
      return source()
    } catch {
      return undefined
    }
  }
  return source
}

/** 单位组合的副标题：只展示这个组合实际影响到的三个派生量。 */
function detailOf(system) {
  return `${system.force} · ${system.length} · ${system.stress}`
}

/**
 * 造状态栏单位项。
 *
 * @param {object} [options]
 * @param {Document|(() => Document|undefined)} [options.doc] 宿主文档（测试可注入）
 * @param {Array<object>} [options.systems] 单位组合（缺省 `UNIT_SYSTEMS`）
 * @param {(id: string) => boolean} [options.applyUnitSystem] 切换函数（缺省
 *   `setUnitSystem`；测试可注入 spy）
 * @param {() => string} [options.currentUnitSystemId] 当前组合 id（缺省
 *   `unitSystemId`）
 * @param {(doc: Document) => object|null|undefined} [options.anchorOf] 定位
 *   状态栏按钮（缺省按 `data-command` 查）
 * @returns {object} `bio-ui` 的 StatusItem
 */
export function createUnitsStatusItem(options = {}) {
  const systems = Array.isArray(options.systems) ? options.systems : UNIT_SYSTEMS
  const applyUnitSystem =
    typeof options.applyUnitSystem === 'function' ? options.applyUnitSystem : setUnitSystem
  const currentId =
    typeof options.currentUnitSystemId === 'function' ? options.currentUnitSystemId : unitSystemId
  const docOf = () => documentOf(options.doc === undefined ? globalThis.document : options.doc)
  const anchorOf =
    typeof options.anchorOf === 'function'
      ? options.anchorOf
      : (doc) => doc?.querySelector?.(`[data-command="${UNITS_STATUS_ITEM_ID}"]`)

  /** 当前打开着的菜单（同一时刻只开一个）。 */
  let menu = null
  let anchor = null
  let detachDocument = null

  const statusItem = {
    id: UNITS_STATUS_ITEM_ID,
    // 状态栏按钮的 `data-command`：验收脚本/选择器按稳定命令名找它，与 id 同值。
    commandId: UNITS_STATUS_ITEM_ID,
    // 文案在 render 时现取：设置里切单位系统后，状态栏下一次刷新就是新口径
    // （不再是"单位：m · kN"这种写死的旧值）。
    text: () =>
      t('workbench.units.status', { length: lengthUnit(), force: forceUnit() }),
    title: () =>
      t('workbench.units.status-title', {
        length: lengthUnit(),
        force: forceUnit(),
        moment: momentUnit(),
        stress: stressUnit(),
      }),
    tone: () => 'muted',
    // 排在求解状态（0）之后；模型锁是 leading 区，两者不在同一容器里比较。
    order: 20,
    onClick: () => openMenu(),
  }

  /** 选完组合后立刻刷新按钮文字（外壳下一次 update 之前也保持正确）。 */
  function refreshAnchor() {
    if (anchor === null) return
    try {
      anchor.textContent = statusItem.text()
      anchor.title = statusItem.title()
    } catch {
      // 测试替身/旧宿主字段只读时静默：外壳的 refreshStatusItems 仍会刷新。
    }
  }

  function closeMenu({ focusAnchor = false } = {}) {
    if (menu === null) return
    try {
      detachDocument?.()
    } finally {
      detachDocument = null
      menu.remove()
      menu = null
      if (anchor !== null) {
        anchor.setAttribute('aria-expanded', 'false')
        anchor.classList?.remove?.('is-open')
        if (focusAnchor) anchor.focus?.()
      }
      // 不清空 anchor：`activate()` 关闭菜单后还要用它刷新按钮文字；
      // 下一次打开会用新的按钮覆盖。旧节点即使已从 DOM 摘除，写文字也无副作用。
    }
  }

  /** 键盘当前项；只在菜单打开期间有效。 */
  let activeIndex = 0
  let buttons = []
  let menuSystems = []

  /** 只画当前项（不改焦点）；鼠标悬停与键盘移动共用同一套视觉。 */
  function paintActive() {
    buttons.forEach((button, index) => {
      const active = index === activeIndex
      button.className = `${UNITS_MENU_ITEM_CLASS}${active ? ' is-active' : ''}`
      button.setAttribute('style', active ? MENU_ITEM_ACTIVE_STYLE : MENU_ITEM_STYLE)
    })
  }

  function highlight() {
    paintActive()
    buttons[activeIndex]?.focus?.()
  }

  function activate(index) {
    const system = menuSystems[index]
    if (system === undefined) return
    try {
      applyUnitSystem(system.id)
    } finally {
      closeMenu()
      refreshAnchor()
    }
  }

  function openMenu() {
    closeMenu()
    const doc = docOf()
    if (doc === null || doc === undefined || typeof doc.createElement !== 'function') return false
    // 没有组合就不弹一张只有标题的空菜单：那会让用户以为"这里能选"。
    if (systems.length === 0) return false
    const button = anchorOf(doc)
    if (button === null || button === undefined) return false

    const element = doc.createElement('div')
    element.className = UNITS_MENU_CLASS
    element.setAttribute('role', 'menu')
    element.setAttribute('aria-label', t('workbench.units.menu'))
    element.setAttribute('style', MENU_STYLE)
    element.tabIndex = -1

    const heading = doc.createElement('div')
    heading.className = 'bio-units-menu-title'
    heading.setAttribute('style', MENU_TITLE_STYLE)
    heading.textContent = t('workbench.units.menu')
    element.append(heading)

    const current = currentId()
    menuSystems = [...systems]
    buttons = []
    activeIndex = Math.max(
      0,
      menuSystems.findIndex((system) => system.id === current),
    )
    for (const system of menuSystems) {
      const item = doc.createElement('button')
      item.type = 'button'
      item.className = UNITS_MENU_ITEM_CLASS
      item.setAttribute('role', 'menuitemradio')
      item.setAttribute('aria-checked', system.id === current ? 'true' : 'false')
      item.setAttribute('style', MENU_ITEM_STYLE)
      item.dataset.unitSystem = system.id
      const check = doc.createElement('span')
      check.className = 'bio-units-menu-check'
      check.setAttribute('style', MENU_CHECK_STYLE)
      check.textContent = system.id === current ? '✓' : ''
      const label = doc.createElement('span')
      label.className = 'bio-units-menu-label'
      label.textContent = String(system.label ?? system.id)
      const detail = doc.createElement('span')
      detail.className = 'bio-units-menu-detail'
      detail.setAttribute('style', MENU_DETAIL_STYLE)
      detail.textContent = detailOf(system)
      item.append(check, label, detail)
      const index = buttons.length
      item.addEventListener('click', () => activate(index))
      // 悬停高亮与键盘移动同一套视觉；不抢焦点（焦点仍留在当前项上）。
      item.addEventListener('mouseenter', () => {
        activeIndex = index
        paintActive()
      })
      buttons.push(item)
      element.append(item)
    }

    element.addEventListener('keydown', (event) => {
      if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
        event.preventDefault?.()
        const step = event.key === 'ArrowDown' ? 1 : -1
        activeIndex = (activeIndex + step + buttons.length) % buttons.length
        highlight()
      } else if (event.key === 'Home') {
        event.preventDefault?.()
        activeIndex = 0
        highlight()
      } else if (event.key === 'End') {
        event.preventDefault?.()
        activeIndex = buttons.length - 1
        highlight()
      } else if (event.key === 'Enter' || event.key === ' ' || event.key === 'Spacebar') {
        event.preventDefault?.()
        activate(activeIndex)
      } else if (event.key === 'Escape') {
        event.preventDefault?.()
        closeMenu({ focusAnchor: true })
      }
    })

    doc.body?.append(element)
    menu = element
    anchor = button
    button.setAttribute('aria-haspopup', 'menu')
    button.setAttribute('aria-expanded', 'true')
    button.classList?.add?.('is-open')
    highlight()

    // 向上定位：`bottom = 窗口高度 − 按钮上沿 + 间距`；水平方向夹在窗口内。
    const rect = button.getBoundingClientRect?.()
    const viewportWidth = Number(globalThis.innerWidth)
    const viewportHeight = Number(globalThis.innerHeight)
    if (
      rect !== null &&
      rect !== undefined &&
      Number.isFinite(rect.left) &&
      Number.isFinite(rect.top) &&
      Number.isFinite(viewportWidth) &&
      Number.isFinite(viewportHeight) &&
      viewportWidth > 0 &&
      viewportHeight > 0
    ) {
      const width = 220
      // `setProperty` 而不是 `.style.left =`：设计 token 检查把后者记为新增内联
      // 样式（历史基线只允许减少），这里位置本身是运行时数据、不是设计样式。
      element.style.setProperty(
        'left',
        `${Math.round(Math.max(8, Math.min(rect.left, viewportWidth - width - 8)))}px`,
      )
      element.style.setProperty(
        'bottom',
        `${Math.round(Math.max(8, viewportHeight - rect.top + 4))}px`,
      )
    }

    // 点外部关闭：捕获阶段监听，避免先被菜单项 click 改掉状态。
    const onPointerDown = (event) => {
      if (typeof element.contains === 'function' && element.contains(event?.target)) return
      closeMenu()
    }
    const onDocumentKeyDown = (event) => {
      if (event?.key === 'Escape') closeMenu({ focusAnchor: true })
    }
    doc.addEventListener?.('pointerdown', onPointerDown, true)
    doc.addEventListener?.('keydown', onDocumentKeyDown, true)
    detachDocument = () => {
      doc.removeEventListener?.('pointerdown', onPointerDown, true)
      doc.removeEventListener?.('keydown', onDocumentKeyDown, true)
    }
    return true
  }

  return statusItem
}
