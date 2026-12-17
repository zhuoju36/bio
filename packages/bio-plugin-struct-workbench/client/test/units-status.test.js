/**
 * 状态栏「模型单位」项（P161）的契约。
 *
 * 两个决策点：
 *  - 文案/标题必须是**函数**，切语言后由外壳重新求值（不能注册时冻结中文）；
 *  - 装配层用稳定 id 注册恰好一条，并在卸载时 dispose；宿主没有
 *    `registerStatusItem` 时不能因为这条可选能力把整个工作台装崩。
 */
import assert from 'node:assert/strict'
import { test } from 'node:test'

import { setLocale, translate } from '../i18n.js'
import { workbenchClient } from '../index.js'
import { MEMBER_DESIGN_TAB_ID } from '../result-tabs.js'
import {
  UNITS_MENU_CLASS,
  UNITS_MENU_ITEM_CLASS,
  UNITS_STATUS_ITEM_ID,
  createUnitsStatusItem,
} from '../units-status.js'
import { UNIT_SYSTEMS, setUnitSystem, unitSystemId } from '../units.js'
import { createStubDocument, findByClass } from './dom-stub.js'
import { sampleDocument } from './fixtures.js'

/**
 * 菜单测试的最小环境：替身文档 + 状态栏按钮 + 可派发的 document 事件。
 *
 * `units-status.js` 用 `querySelector('[data-command=...]')` 定位按钮；测试直接
 * 注入 `anchorOf`，不依赖替身没实现的 selector。
 */
function makeMenuEnvironment() {
  const doc = createStubDocument()
  doc.head = doc.createElement('head')
  doc.body = doc.createElement('body')
  const listeners = new Map()
  doc.addEventListener = (type, handler) => {
    const list = listeners.get(type) ?? []
    list.push(handler)
    listeners.set(type, list)
  }
  doc.removeEventListener = (type, handler) => {
    const list = listeners.get(type) ?? []
    listeners.set(
      type,
      list.filter((item) => item !== handler),
    )
  }
  doc.dispatch = (type, extra = {}) => {
    for (const handler of [...(listeners.get(type) ?? [])]) handler({ type, target: doc, ...extra })
  }
  const anchor = doc.createElement('button')
  anchor.className = 'bio-status-item'
  anchor.textContent = '单位：m · kN'
  anchor.title = 'tooltip'
  // 状态栏在窗口底部：给一个靠下的方框，验证菜单向上定位。
  anchor.getBoundingClientRect = () => ({ left: 120, top: 700, right: 180, bottom: 720 })
  doc.body.append(anchor)
  return { doc, anchor }
}

/** 在给定窗口尺寸下执行（菜单定位读 `innerWidth/innerHeight`）。 */
function withViewport(width, height, run) {
  const previous = { width: globalThis.innerWidth, height: globalThis.innerHeight }
  globalThis.innerWidth = width
  globalThis.innerHeight = height
  try {
    return run()
  } finally {
    globalThis.innerWidth = previous.width
    globalThis.innerHeight = previous.height
  }
}

function menuOf(doc) {
  return findByClass(doc.body, UNITS_MENU_CLASS)[0]
}

test('单位状态项：id 稳定、中英文案是函数（切语言即变）、tooltip 说明 SI 口径', () => {
  const item = createUnitsStatusItem()
  assert.equal(item.id, UNITS_STATUS_ITEM_ID)
  assert.equal(item.id, 'struct-workbench.units')
  assert.equal(item.commandId, 'struct-workbench.units', 'data-command 与稳定 id 同值')
  // 排在求解状态（order 0）之后；模型锁是 leading 区，不在此区比较。
  assert.equal(item.order, 20)
  assert.equal(item.tone(), 'muted')

  assert.equal(item.text(), '单位：m · kN')
  // 缺省单位系统 kN-m：力 kN、长度 m（旧文案相同，但现在是**派生**的）
  assert.equal(
    item.title(),
    translate('zh-CN', 'workbench.units.status-title', {
      length: 'm',
      force: 'kN',
      moment: 'kN·m',
      stress: 'kPa',
    }),
  )
  assert.match(item.title(), /SI/)
  assert.match(item.title(), /kN·m/)

  setLocale('en-US')
  try {
    assert.equal(item.text(), 'Units: m · kN', '英文文案由函数现算，不是注册时冻结的中文')
    assert.match(item.title(), /SI/)
  } finally {
    setLocale('zh-CN')
  }
  assert.equal(item.text(), '单位：m · kN')
})

/**
 * 整份工作台的注册替身：记录状态项，重复 id 直接抛错（与真实外壳同口径）。
 * 其余能力给最小实现，让 `apply()` 能装配完而不发通知。
 */
function createStatusApi({ withStatus = true } = {}) {
  const statusItems = new Map()
  const tabs = new Map()
  const notifications = []
  const api = {
    registerPanel: () => () => {},
    registerRibbonCommand: () => () => {},
    registerRibbonTab(tab) {
      tabs.set(tab.id, tab)
      return () => tabs.delete(tab.id)
    },
    // apply 会发布 bio.selection.v1；给最小注册表，装配期不应因缺 services 告警。
    services: {
      provide: () => () => {},
      get: () => undefined,
      subscribe: () => () => {},
      ids: () => [],
    },
    notify(message, kind) {
      notifications.push({ message, kind })
    },
    setStatus() {},
    structWorkbench: { document: () => sampleDocument() },
  }
  if (withStatus) {
    api.registerStatusItem = (item) => {
      if (statusItems.has(item.id)) throw new Error(`状态项 id ${item.id} 重复注册`)
      statusItems.set(item.id, item)
      return {
        update() {},
        dispose() {
          statusItems.delete(item.id)
        },
      }
    }
  }
  return { api, statusItems, tabs, notifications }
}

test('装配：登记共享「构件设计」Ribbon 页签；卸载时注销', () => {
  const { api, tabs, notifications } = createStatusApi()
  const dispose = workbenchClient.apply(api)
  try {
    assert.deepEqual(notifications, [], '装配期间不应有注册失败/连接失败提示')
    const tab = tabs.get(MEMBER_DESIGN_TAB_ID)
    assert.ok(tab, '工作台必须登记四个设计插件共用的「构件设计」页签')
    assert.equal(tab.title, '构件设计')
    assert.equal(tab.order, 1000)
  } finally {
    dispose()
  }
  assert.equal(tabs.has(MEMBER_DESIGN_TAB_ID), false, '卸载必须注销共享页签')
})

test('装配：注册恰好一条 struct-workbench.units；卸载时注销', () => {
  const { api, statusItems, notifications } = createStatusApi()
  const dispose = workbenchClient.apply(api)
  try {
    assert.deepEqual(notifications, [], '装配期间不应有注册失败/连接失败提示')
    const units = statusItems.get('struct-workbench.units')
    assert.ok(units, '状态栏必须出现单位项')
    assert.equal(units.text(), '单位：m · kN')
    assert.equal(
      [...statusItems.keys()].filter((id) => id === 'struct-workbench.units').length,
      1,
      '单位项只能注册一次',
    )
    // 求解状态/模型锁仍在：单位项是**新增**，不是替换掉既有状态项。
    assert.ok(statusItems.has('struct.analysis.status'))
    assert.ok(statusItems.has('struct.model.toggle-lock'))
  } finally {
    dispose()
  }
  assert.equal(statusItems.has('struct-workbench.units'), false, '面板卸载必须 dispose 状态项')
})

test('装配：宿主没有 registerStatusItem 时照常装配（可选能力，不阻断其余入口）', () => {
  const { api, notifications } = createStatusApi({ withStatus: false })
  let dispose = () => {}
  assert.doesNotThrow(() => {
    dispose = workbenchClient.apply(api)
  })
  assert.deepEqual(notifications, [], '缺少状态栏能力不是错误，不应弹提示')
  assert.doesNotThrow(() => dispose())
})

test('上拉菜单：点击状态栏按钮列出 units.js 的全部组合，当前项打勾并向上定位', () => {
  const { doc, anchor } = makeMenuEnvironment()
  const item = createUnitsStatusItem({ doc, anchorOf: () => anchor })

  withViewport(1280, 800, () => {
    assert.equal(item.onClick(), true)
  })

  const menu = menuOf(doc)
  assert.ok(menu, '点击后必须出现菜单')
  assert.equal(menu.getAttribute('role'), 'menu')
  assert.equal(menu.getAttribute('aria-label'), translate('zh-CN', 'workbench.units.menu'))
  assert.equal(anchor.getAttribute('aria-expanded'), 'true')
  assert.ok(menu.style.bottom, '菜单向上弹：用 bottom 定位')
  assert.equal(menu.style.bottom, '104px', 'bottom = 窗口高 800 − 按钮上沿 700 + 4')
  assert.equal(menu.style.left, '120px')

  const rows = findByClass(menu, UNITS_MENU_ITEM_CLASS)
  assert.equal(rows.length, UNIT_SYSTEMS.length, '四种组合都要列出来')
  assert.deepEqual(
    rows.map((row) => row.dataset.unitSystem),
    UNIT_SYSTEMS.map((system) => system.id),
  )
  assert.equal(rows[0].getAttribute('aria-checked'), 'true', '缺省 kN-m 是当前项')
  assert.equal(rows[0].textContent.includes('✓'), true)
  for (const row of rows.slice(1)) assert.equal(row.getAttribute('aria-checked'), 'false')
  // 每个组合都带派生量副标题（力 · 长度 · 应力），不是只有 id。
  assert.match(rows[0].textContent, /kN · m · kPa/)
})

test('上拉菜单：选择一项调用现有切换 API、关闭菜单并更新按钮文字', () => {
  const { doc, anchor } = makeMenuEnvironment()
  const calls = []
  const item = createUnitsStatusItem({
    doc,
    anchorOf: () => anchor,
    applyUnitSystem: (id) => {
      calls.push(id)
      return true
    },
  })

  withViewport(1280, 800, () => {
    item.onClick()
  })
  const rows = findByClass(menuOf(doc), UNITS_MENU_ITEM_CLASS)
  rows[1].dispatch('click')

  assert.deepEqual(calls, ['kN-mm'], '点击第二项就切到 kN-mm')
  assert.equal(menuOf(doc), undefined, '选择后关闭菜单')
  assert.equal(anchor.getAttribute('aria-expanded'), 'false')
  assert.equal(anchor.textContent, item.text(), '关闭后按钮文字立即更新')
})

test('上拉菜单：键盘 ↑↓ / Enter 选择，Esc 关闭（菜单与 document 两层都生效）', () => {
  const { doc, anchor } = makeMenuEnvironment()
  const calls = []
  const item = createUnitsStatusItem({
    doc,
    anchorOf: () => anchor,
    applyUnitSystem: (id) => {
      calls.push(id)
      return true
    },
  })

  withViewport(1280, 800, () => {
    item.onClick()
  })
  let menu = menuOf(doc)
  const rows = findByClass(menu, UNITS_MENU_ITEM_CLASS)
  menu.dispatch('keydown', { key: 'ArrowDown', preventDefault() {} })
  assert.match(rows[1].className, /is-active/)
  menu.dispatch('keydown', { key: 'Enter', preventDefault() {} })
  assert.deepEqual(calls, ['kN-mm'])
  assert.equal(menuOf(doc), undefined)

  // 重新打开：Esc 在菜单自身处理。
  withViewport(1280, 800, () => {
    item.onClick()
  })
  menu = menuOf(doc)
  menu.dispatch('keydown', { key: 'Escape', preventDefault() {} })
  assert.equal(menuOf(doc), undefined)

  // 重新打开：Esc 在 document 捕获层处理（焦点不在菜单里时也能关）。
  withViewport(1280, 800, () => {
    item.onClick()
  })
  doc.dispatch('keydown', { key: 'Escape' })
  assert.equal(menuOf(doc), undefined)
})

test('上拉菜单：没有可用组合时不显示假菜单；没有按钮也不弹', () => {
  const { doc, anchor } = makeMenuEnvironment()
  const empty = createUnitsStatusItem({ doc, anchorOf: () => anchor, systems: [] })
  assert.equal(empty.onClick(), false)
  assert.equal(menuOf(doc), undefined, '空组合不弹只有标题的菜单')
  assert.equal(anchor.getAttribute('aria-expanded'), undefined)

  const noAnchor = createUnitsStatusItem({ doc, anchorOf: () => undefined })
  assert.equal(noAnchor.onClick(), false)
  assert.equal(menuOf(doc), undefined, '找不到状态栏按钮时不猜位置')
})

test('上拉菜单：默认路径真的切换单位系统并持久化口径（关闭后按钮文字同步）', () => {
  const { doc, anchor } = makeMenuEnvironment()
  const before = unitSystemId()
  const target = before === 'N-mm' ? 'kN-m' : 'N-mm'
  const item = createUnitsStatusItem({ doc, anchorOf: () => anchor })
  try {
    withViewport(1280, 800, () => {
      item.onClick()
    })
    findByClass(menuOf(doc), UNITS_MENU_ITEM_CLASS)
      .find((row) => row.dataset.unitSystem === target)
      .dispatch('click')
    assert.equal(unitSystemId(), target)
    assert.equal(anchor.textContent, item.text())
    assert.match(anchor.textContent, /单位：/)
  } finally {
    setUnitSystem(before)
  }
})
