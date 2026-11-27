/**
 * 「结果视图 → 结果表分量」联动测试。
 *
 * 决策点：
 *  - 命令 id 映射只覆盖 9 个结果视图里的 7 个（`none` 是原始模型，`stress` /
 *    `mode` 不是单分量内力图，**不能**把表切到一个与画布无关的分量）；
 *  - 点击委托沿 `parentNode` 上溯（真实浏览器里点到的是按钮里的 svg/span），
 *    不按标题文字猜；
 *  - 两条通道（窗口事件 / 功能区点击）各自独立，卸载后都不再回调；
 *  - 拿不到功能区根节点时 `active.ribbonClick === false`，不假装联动生效。
 */
import assert from 'node:assert/strict'
import { test } from 'node:test'

import {
  RESULT_VIEW_EVENT,
  commandIdOfTarget,
  componentForResultView,
  componentForResultViewCommand,
  componentForResultViewEvent,
  createResultViewLink,
} from '../result-view-link.js'
import { createStubDocument } from './dom-stub.js'

// 结构插件的结果视图命令清单（对照用：运行时两插件互不依赖，测试可以读对方）。
import * as structViewCommands from '../../../bio-plugin-struct/client/view-commands.js'

const isMappedComponent = (commandId) => componentForResultViewCommand(commandId) !== undefined

/** 最小 window 替身：只实现 add/remove/dispatchEventListener。 */
function createStubWindow() {
  const listeners = new Map()
  return {
    addEventListener(type, handler) {
      const list = listeners.get(type) ?? []
      list.push(handler)
      listeners.set(type, list)
    },
    removeEventListener(type, handler) {
      const list = listeners.get(type) ?? []
      listeners.set(
        type,
        list.filter((item) => item !== handler),
      )
    },
    dispatchEvent(event) {
      for (const handler of [...(listeners.get(event.type) ?? [])]) handler(event)
    },
    listenerCount(type) {
      return (listeners.get(type) ?? []).length
    },
  }
}

test('命令 id → 分量：7 个结果视图按钮；stress / mode / 未知命令不改分量', () => {
  assert.equal(componentForResultViewCommand('struct.result.deformation'), 'displacement')
  assert.equal(componentForResultViewCommand('struct.result.moment-my'), 'M_y')
  assert.equal(componentForResultViewCommand('struct.result.moment-mz'), 'M_z')
  assert.equal(componentForResultViewCommand('struct.result.shear-y'), 'V_y')
  assert.equal(componentForResultViewCommand('struct.result.shear-z'), 'V_z')
  assert.equal(componentForResultViewCommand('struct.result.axial'), 'N')
  assert.equal(componentForResultViewCommand('struct.result.torsion'), 'T')
  assert.equal(componentForResultViewCommand('struct.result.stress'), undefined)
  assert.equal(componentForResultViewCommand('struct.result.mode'), undefined)
  assert.equal(componentForResultViewCommand('toString'), undefined, '原型键不能被当成命令')
  assert.equal(componentForResultViewCommand(undefined), undefined)
})

test('结果视图名 → 分量：deformation / momentY …；stress / mode 不映射', () => {
  assert.equal(componentForResultView('deformation'), 'displacement')
  assert.equal(componentForResultView('momentY'), 'M_y')
  assert.equal(componentForResultView('momentZ'), 'M_z')
  assert.equal(componentForResultView('shearY'), 'V_y')
  assert.equal(componentForResultView('shearZ'), 'V_z')
  assert.equal(componentForResultView('axial'), 'N')
  assert.equal(componentForResultView('torsion'), 'T')
  assert.equal(componentForResultView('stress'), undefined)
  assert.equal(componentForResultView('mode'), undefined)
})

test('事件载荷：component / command / view / resultView 四种写法都认', () => {
  assert.equal(componentForResultViewEvent({ component: 'M_z' }), 'M_z')
  assert.equal(componentForResultViewEvent({ command: 'struct.result.shear-z' }), 'V_z')
  assert.equal(componentForResultViewEvent({ view: 'axial' }), 'N')
  assert.equal(componentForResultViewEvent({ resultView: 'torsion' }), 'T')
  assert.equal(componentForResultViewEvent({ view: 'stress' }), undefined)
  assert.equal(componentForResultViewEvent(null), undefined)
  assert.equal(componentForResultViewEvent('M_z'), undefined)
})

test('commandIdOfTarget：从按钮里的子节点上溯到 data-command', () => {
  const document = createStubDocument()
  const root = document.createElement('div')
  const button = document.createElement('button')
  button.dataset.command = 'struct.result.shear-z'
  const icon = document.createElement('span')
  button.append(icon)
  root.append(button)

  assert.equal(commandIdOfTarget(icon), 'struct.result.shear-z')
  // DOM 没有 dataset 时读 attribute（替身两种都有，真实 DOM 也是）。
  const legacy = document.createElement('button')
  legacy.setAttribute('data-command', 'struct.result.axial')
  assert.equal(commandIdOfTarget(legacy), 'struct.result.axial')
  assert.equal(commandIdOfTarget(root), undefined)
  assert.equal(commandIdOfTarget(null), undefined)
})

test('功能区点击委托：点到按钮里的图标也切到对应分量', () => {
  const document = createStubDocument()
  const root = document.createElement('div')
  const button = document.createElement('button')
  button.dataset.command = 'struct.result.shear-z'
  const icon = document.createElement('span')
  button.append(icon)
  root.append(button)

  const changes = []
  const link = createResultViewLink({ ribbonRoot: root, onChange: (c) => changes.push(c) })
  assert.deepEqual(link.active, { ribbonClick: true, windowEvent: false })

  // 真实浏览器里 click 会从子节点冒泡到功能区根节点；DOM 替身不冒泡，
  // 所以在根节点上派发并把 target 设成图标——这正是监听器实际看到的事件。
  root.dispatch('click', { target: icon })
  assert.deepEqual(changes, ['V_z'])

  // 点功能区里的非结果命令（例如「结果表」命令）不改分量。
  const tableButton = document.createElement('button')
  tableButton.dataset.command = 'struct.result.table'
  root.append(tableButton)
  root.dispatch('click', { target: tableButton })
  assert.deepEqual(changes, ['V_z'], '不认识的命令不改分量')

  link.dispose()
  root.dispatch('click', { target: icon })
  assert.deepEqual(changes, ['V_z'], '卸载后不再回调')
})

test('窗口事件通道：bio:struct-result-view 的 detail 驱动联动；dispose 摘监听', () => {
  const win = createStubWindow()
  const changes = []
  const link = createResultViewLink({ targetWindow: win, onChange: (c) => changes.push(c) })
  assert.deepEqual(link.active, { ribbonClick: false, windowEvent: true })

  win.dispatchEvent({ type: RESULT_VIEW_EVENT, detail: { command: 'struct.result.moment-mz' } })
  win.dispatchEvent({ type: RESULT_VIEW_EVENT, detail: { view: 'stress' } })
  // 「原始模型」不联动：结果表保持用户当前分量。
  win.dispatchEvent({ type: RESULT_VIEW_EVENT, detail: { view: 'none' } })
  win.dispatchEvent({ type: RESULT_VIEW_EVENT, detail: { component: 'N' } })
  assert.deepEqual(changes, ['M_z', 'N'])

  link.dispose()
  assert.equal(win.listenerCount(RESULT_VIEW_EVENT), 0)
  win.dispatchEvent({ type: RESULT_VIEW_EVENT, detail: { component: 'T' } })
  assert.deepEqual(changes, ['M_z', 'N'], '卸载后不再回调')
})

test('两条通道都没有目标时不报错、active 全 false', () => {
  const link = createResultViewLink({})
  assert.deepEqual(link.active, { ribbonClick: false, windowEvent: false })
  link.dispose()
  link.dispose() // 重复卸载是幂等的
})

test('映射与结构插件的 RESULT_VIEW_COMMANDS 对照：命令 id / 视图名不漂移', () => {
  // 另一个议程（bio-plugin-struct）新增/改名结果视图命令时，这里会红——
  // 联动映射是"按命令 id"接的，id 变了必须同步，否则点了没反应且没有报错。
  const { RESULT_VIEW_COMMANDS } = structViewCommands
  // `stress` / `frameStress` 都不是单分量内力图（一个是利用率、一个是截面应力
  // 云图），不能把结果表切到一个与画布无关的分量；`none` 是原始模型。
  const mapped = RESULT_VIEW_COMMANDS.filter(
    (command) =>
      command.view !== 'stress' &&
      command.view !== 'frameStress' &&
      command.view !== 'none',
  )
  for (const command of mapped) {
    assert.equal(
      componentForResultViewCommand(command.id),
      componentForResultView(command.view),
      `命令 ${command.id}（视图 ${command.view}）的两套映射必须指向同一分量`,
    )
    assert.equal(
      isMappedComponent(command.id),
      true,
      `命令 ${command.id} 的结果视图应在结果表有对应分量`,
    )
  }
  // 七个结果视图（变形 + 六个内力）全部覆盖，none / stress / frameStress 不覆盖。
  assert.equal(mapped.length, 7)
  assert.equal(componentForResultViewCommand('struct.result.stress'), undefined)
  // 「原始模型」不是某个结果分量的图：两套映射都必须没有它，否则点一下就会
  // 把结果表切到某一列（用户只是不想看结果，不是想换分量）。
  assert.equal(componentForResultViewCommand('struct.result.none'), undefined)
  assert.equal(componentForResultView('none'), undefined)
})
