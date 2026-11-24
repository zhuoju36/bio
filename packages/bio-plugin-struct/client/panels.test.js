/**
 * 面板注册契约（替身外壳）。
 *
 * 这里不 import `index.js`/`viewport.js`：视口的 `mount` 依赖 three.js 与
 * `/vendor/jsm/**`，Node 跑不起来。真正要钉住的是**外壳只认的那几个字段**
 * （`bio-ui/src/types.ts` 的 `PanelDescriptor`：id / slot / group / order），
 * 它们全部来自 `panel-meta.js`——`viewport.js` 经 `createViewportPanel()`、
 * `members.js` 经对象展开使用同一份元数据，所以断言元数据等价于断言注册出去的面板。
 *
 * 旧「平衡与溯源」面板（`bio-plugin-struct.results`）已按用户裁决移除：
 * 右栏不再有第四个标签；它独有的平衡校核改以区域贡献挂进工作台「结果」面板
 * （见 `balance-section.js`），本文件同时钉住那个落点。
 *
 * "替身外壳"只做一件事：按真实的 `registerPanel` 契约收集面板并对重复 id
 * 报错。排序规则不在这里重写——它属于 `bio-ui/src/shell.ts`，已由
 * `bio-ui/src/shell.test.ts` 覆盖；本测试只验证**输入**（同组 + order 大小）
 * 满足"工作台在前、本插件面板在后"。
 */
import assert from 'node:assert/strict'
import test from 'node:test'

import { isNamespacedId } from '../../bio-ui/src/namespace.ts'
import { loadsPanel as workbenchLoads } from '../../bio-plugin-struct-workbench/client/loads.js'
import { propertiesPanel as workbenchProperties } from '../../bio-plugin-struct-workbench/client/properties.js'
import { resultsPanel as workbenchResults } from '../../bio-plugin-struct-workbench/client/results.js'
import { balanceContribution } from './balance-section.js'
import { setLocale, translate } from './i18n.js'
import { membersPanel } from './members.js'
import * as panelMeta from './panel-meta.js'
import { createViewportPanel, membersPanelMeta, viewportPanelMeta } from './panel-meta.js'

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

/** 本插件注册的两个面板（视口用真实工厂，只把 mount 换成不会碰 DOM 的桩）。 */
function registerAll(harness) {
  const stubMount = () => () => {}
  harness.api.registerPanel(createViewportPanel(stubMount))
  harness.api.registerPanel(membersPanel)
}

test('注册的两个面板 id 全部是 bio-plugin-struct.<name>，不触发 legacy. 兜底', () => {
  const harness = createShellHarness()
  registerAll(harness)
  assert.deepEqual(
    harness.panels.map((panel) => panel.id),
    ['bio-plugin-struct.viewport', 'bio-plugin-struct.members'],
  )
  assert.equal(
    harness.panels.some((panel) => panel.id === 'bio-plugin-struct.results'),
    false,
    '旧「平衡与溯源」面板不能再注册',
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

test('右栏：构件与截面仍在 properties 组、order 90（工作台 10 排在前）', () => {
  const harness = createShellHarness()
  registerAll(harness)
  const members = harness.panels.find((panel) => panel.id === 'bio-plugin-struct.members')
  assert.equal(members.slot, 'right')
  assert.equal(members.group, 'properties')
  assert.equal(members.order, 90)
  assert.equal(members.group, workbenchProperties.group, '必须与工作台属性同组')
  assert.ok(members.order > workbenchProperties.order, '组内顺序按 order：本插件面板排在工作台属性之后')
})

test('右栏标签不重复：只剩「构件与截面」，不再有「平衡与溯源」', () => {
  const rightPanels = [workbenchProperties, workbenchLoads, workbenchResults, membersPanel]
  const titles = rightPanels.map((panel) => panel.title)
  assert.equal(
    new Set(titles).size,
    titles.length,
    `右栏出现重复标签：${titles.join(' | ')}`,
  )
  // 「构件与截面」保留自己的名字：它是唯一能改截面并重新求解的面板。
  assert.notEqual(membersPanel.title, workbenchProperties.title)
  // 旧面板的标题必须从右栏彻底消失，而不是换了个 id 继续挂着。
  assert.equal(
    rightPanels.some((panel) => panel.title === '平衡与溯源'),
    false,
  )
})

test('面板元数据与描述符同源：members 展开的就是 panel-meta 的值', () => {
  assert.equal(membersPanel.id, membersPanelMeta.id)
  assert.equal(membersPanel.title, membersPanelMeta.title)
  assert.equal(membersPanel.group, membersPanelMeta.group)
  assert.equal(membersPanel.order, membersPanelMeta.order)
})

test('panel-meta 不再导出 resultsPanelMeta（不是隐藏，是移除）', () => {
  assert.equal('resultsPanelMeta' in panelMeta, false)
})

test('平衡校核挂在工作台「结果」面板声明的 results.sections 区域，而不是新面板', () => {
  assert.equal(balanceContribution.to, 'results.sections')
  assert.equal(balanceContribution.id, 'bio-plugin-struct.balance')
  assert.equal(isNamespacedId(balanceContribution.id), true)
  assert.equal(typeof balanceContribution.render, 'function')
  // 区域必须确实被宿主声明；否则贡献会一直排队，界面上看不到。
  assert.equal(workbenchResults.regions.includes(balanceContribution.to), true)
})

test('面板标题随语言变化：段标题/下拉选项在渲染时取词条，不在模块加载时冻结', () => {
  assert.equal(viewportPanelMeta.title, translate('zh-CN', 'struct.panel.viewport'))
  assert.equal(membersPanelMeta.title, translate('zh-CN', 'struct.panel.members'))
  const viewport = createViewportPanel(() => () => {})
  assert.equal(viewport.title, translate('zh-CN', 'struct.panel.viewport'))
  assert.equal(membersPanel.title, translate('zh-CN', 'struct.panel.members'))
  setLocale('en-US')
  try {
    assert.equal(viewport.title, translate('en-US', 'struct.panel.viewport'))
    assert.equal(membersPanel.title, translate('en-US', 'struct.panel.members'))
    // 与工作台「属性」同组时的下拉选项也应是英文（两个面板各自取自己的标题）。
    assert.notEqual(membersPanel.title, workbenchProperties.title)
  } finally {
    setLocale('zh-CN')
  }
  assert.equal(viewport.title, translate('zh-CN', 'struct.panel.viewport'))
})
