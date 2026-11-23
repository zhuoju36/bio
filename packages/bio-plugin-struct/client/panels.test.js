/**
 * 面板注册契约（替身外壳）。
 *
 * 这里不 import `index.js`/`viewport.js`：视口的 `mount` 依赖 three.js 与
 * `/vendor/jsm/**`，Node 跑不起来。真正要钉住的是**外壳只认的那几个字段**
 * （`bio-ui/src/types.ts` 的 `PanelDescriptor`：id / slot / group / order），
 * 它们全部来自 `panel-meta.js`——`viewport.js` 经 `createViewportPanel()`、
 * `results.js`/`members.js` 经对象展开使用同一份元数据，所以断言元数据
 * 等价于断言注册出去的面板。
 *
 * "替身外壳"只做一件事：按真实的 `registerPanel` 契约收集面板并对重复 id
 * 报错。排序规则不在这里重写——它属于 `bio-ui/src/shell.ts`，已由
 * `bio-ui/src/shell.test.ts` 覆盖；本测试只验证**输入**（同组 + order 大小）
 * 满足"工作台在前、旧面板在后"。
 */
import assert from 'node:assert/strict'
import test from 'node:test'

import { isNamespacedId } from '../../bio-ui/src/namespace.ts'
import { loadsPanel as workbenchLoads } from '../../bio-plugin-struct-workbench/client/loads.js'
import { propertiesPanel as workbenchProperties } from '../../bio-plugin-struct-workbench/client/properties.js'
import { resultsPanel as workbenchResults } from '../../bio-plugin-struct-workbench/client/results.js'
import { membersPanel } from './members.js'
import {
  createViewportPanel,
  membersPanelMeta,
  resultsPanelMeta,
  viewportPanelMeta,
} from './panel-meta.js'
import { resultsPanel } from './results.js'

/** 替身外壳：只实现 `registerPanel`，重复 id 立即失败（真实外壳同样抛错）。 */
function createShellHarness() {
  const panels = []
  const api = {
    registerPanel(panel) {
      assert.equal(
        panels.some((item) => item.id === panel.id),
        false,
        `面板 id 重复：${panel.id}`,
      )
      panels.push(panel)
      return () => {
        const index = panels.indexOf(panel)
        if (index >= 0) panels.splice(index, 1)
      }
    },
  }
  return { api, panels }
}

/** 本插件注册的三个面板（视口用真实工厂，只把 mount 换成不会碰 DOM 的桩）。 */
function registerAll(harness) {
  const stubMount = () => () => {}
  harness.api.registerPanel(createViewportPanel(stubMount))
  harness.api.registerPanel(resultsPanel)
  harness.api.registerPanel(membersPanel)
}

test('注册的三个面板 id 全部是 bio-plugin-struct.<name>，不触发 legacy. 兜底', () => {
  const harness = createShellHarness()
  registerAll(harness)
  assert.deepEqual(
    harness.panels.map((panel) => panel.id),
    ['bio-plugin-struct.viewport', 'bio-plugin-struct.results', 'bio-plugin-struct.members'],
  )
  for (const panel of harness.panels) {
    assert.equal(isNamespacedId(panel.id), true, `${panel.id} 必须是 <plugin-id>.<name>`)
    assert.equal(panel.id.startsWith('legacy.'), false, `${panel.id} 不该依赖兼容前缀`)
  }
})

test('视口：主屏槽位、无分组、order 10（main 只有一个面板时外壳不画标签栏）', () => {
  const harness = createShellHarness()
  registerAll(harness)
  const viewport = harness.panels.find((panel) => panel.id === 'bio-plugin-struct.viewport')
  assert.equal(viewport.slot, 'main')
  assert.equal('group' in viewportPanelMeta, false, 'main 槽位不参与分组')
  assert.equal(viewport.order, 10)
  assert.equal(typeof viewport.mount, 'function')
})

test('右栏：旧面板降级到工作台的同组、order 90（工作台 30/10 排在前）', () => {
  const harness = createShellHarness()
  registerAll(harness)
  const byId = new Map(harness.panels.map((panel) => [panel.id, panel]))

  const results = byId.get('bio-plugin-struct.results')
  assert.equal(results.slot, 'right')
  assert.equal(results.group, 'results')
  assert.equal(results.order, 90)
  assert.equal(results.group, workbenchResults.group, '必须与工作台结果同组，才能相邻排序')
  assert.ok(results.order > workbenchResults.order, '组内顺序按 order：旧面板必须排在工作台之后')

  const members = byId.get('bio-plugin-struct.members')
  assert.equal(members.slot, 'right')
  assert.equal(members.group, 'properties')
  assert.equal(members.order, 90)
  assert.equal(members.group, workbenchProperties.group, '必须与工作台属性同组')
  assert.ok(members.order > workbenchProperties.order, '旧面板必须排在工作台属性之后')
})

test('右栏标签不重复：旧面板的标题不能和工作台的「属性/荷载/结果」撞名', () => {
  const rightPanels = [workbenchProperties, workbenchLoads, workbenchResults, resultsPanel, membersPanel]
  const titles = rightPanels.map((panel) => panel.title)
  assert.equal(
    new Set(titles).size,
    titles.length,
    `右栏出现重复标签：${titles.join(' | ')}`,
  )
  // 「结果」是工作台的主视图；旧面板只保留它没有的平衡校核与溯源，标题据此改名。
  assert.notEqual(resultsPanel.title, workbenchResults.title)
  // 「构件与截面」保留自己的名字：它是唯一能改截面并重新求解的面板。
  assert.notEqual(membersPanel.title, workbenchProperties.title)
})

test('面板元数据与描述符同源：results/members 展开的就是 panel-meta 的值', () => {
  assert.equal(resultsPanel.id, resultsPanelMeta.id)
  assert.equal(resultsPanel.title, resultsPanelMeta.title)
  assert.equal(resultsPanel.group, resultsPanelMeta.group)
  assert.equal(resultsPanel.order, resultsPanelMeta.order)

  assert.equal(membersPanel.id, membersPanelMeta.id)
  assert.equal(membersPanel.title, membersPanelMeta.title)
  assert.equal(membersPanel.group, membersPanelMeta.group)
  assert.equal(membersPanel.order, membersPanelMeta.order)
})
