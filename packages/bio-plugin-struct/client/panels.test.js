/**
 * 面板注册契约（替身外壳）。
 *
 * 这里不 import `index.js`/`viewport.js`：视口的 `mount` 依赖 three.js 与
 * `/vendor/jsm/**`，Node 跑不起来。真正要钉住的是**外壳只认的那几个字段**
 * （`bio-ui/src/types.ts` 的 `PanelDescriptor`：id / slot / group / order），
 * 它们全部来自 `panel-meta.js`——`viewport.js` 经 `createViewportPanel()`
 * 使用同一份元数据，所以断言元数据等价于断言注册出去的面板。
 *
 * 本插件现在**只注册 3D 视口**（`main` 槽位）。旧「构件与截面」面板
 * （`bio-plugin-struct.members`，`properties` 组）与更早的「平衡与溯源」
 * 都按用户裁决移除：右栏「属性」段只留工作台属性面板，组内一个面板就不会
 * 出现段标题下拉。平衡校核没有丢——以区域贡献挂进工作台「分析」面板
 * （见 `balance-section.js`），本文件同时钉住那个落点。
 *
 * "替身外壳"只做一件事：按真实的 `registerPanel` 契约收集面板并对重复 id
 * 报错。排序规则不在本文件重写——它属于 `bio-ui/src/shell.ts`，已由
 * `bio-ui/src/shell.test.ts` 覆盖。
 */
import assert from 'node:assert/strict'
import test from 'node:test'

import { isNamespacedId } from '../../bio-ui/src/namespace.ts'
import { propertiesPanel as workbenchProperties } from '../../bio-plugin-struct-workbench/client/properties.js'
import { caseTreePanel as workbenchCaseTree } from '../../bio-plugin-struct-workbench/client/case-tree.js'
import { balanceContribution } from './balance-section.js'
import { setLocale, translate } from './i18n.js'
import * as panelMeta from './panel-meta.js'
import { createViewportPanel, viewportPanelMeta } from './panel-meta.js'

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

/** 本插件唯一注册的面板：视口用真实工厂，只把 mount 换成不会碰 DOM 的桩。 */
function registerAll(harness) {
  const stubMount = () => () => {}
  harness.api.registerPanel(createViewportPanel(stubMount))
}

test('注册的唯一面板是 bio-plugin-struct.viewport，不触发 legacy. 兜底', () => {
  const harness = createShellHarness()
  registerAll(harness)
  assert.deepEqual(
    harness.panels.map((panel) => panel.id),
    ['bio-plugin-struct.viewport'],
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

test('回归：本插件不再注册右栏面板（属性段只留工作台属性，组内不出现第二个面板）', () => {
  const harness = createShellHarness()
  registerAll(harness)
  assert.deepEqual(
    harness.panels.filter((panel) => panel.slot === 'right'),
    [],
    '右栏面板只能来自工作台；本插件多注册一个就会让段标题出现下拉',
  )
  // 旧「构件与截面」元数据必须从 panel-meta 彻底移除，而不是留一个没人用的导出。
  assert.equal('membersPanelMeta' in panelMeta, false)
  assert.equal(workbenchProperties.group, 'properties')
})

test('panel-meta 不再导出 resultsPanelMeta（不是隐藏，是移除）', () => {
  assert.equal('resultsPanelMeta' in panelMeta, false)
})

test('平衡校核挂在工作台「分析」面板声明的 analysis.sections 区域，而不是结果面板', () => {
  assert.equal(balanceContribution.to, 'analysis.sections')
  assert.equal(balanceContribution.id, 'bio-plugin-struct.balance')
  assert.equal(isNamespacedId(balanceContribution.id), true)
  assert.equal(typeof balanceContribution.render, 'function')
  // 区域必须确实被宿主声明；否则贡献会一直排队，界面上看不到。
  assert.equal(workbenchCaseTree.regions.includes(balanceContribution.to), true)
})

test('视口标题随语言变化：段标题/下拉选项在渲染时取词条，不在模块加载时冻结', () => {
  assert.equal(viewportPanelMeta.title, translate('zh-CN', 'struct.panel.viewport'))
  const viewport = createViewportPanel(() => () => {})
  assert.equal(viewport.title, translate('zh-CN', 'struct.panel.viewport'))
  setLocale('en-US')
  try {
    assert.equal(viewport.title, translate('en-US', 'struct.panel.viewport'))
  } finally {
    setLocale('zh-CN')
  }
  assert.equal(viewport.title, translate('zh-CN', 'struct.panel.viewport'))
})
