import assert from 'node:assert/strict'
import { test } from 'node:test'

import { viewMenuFor as structViewMenuFor } from '../../bio-plugin-struct/client/selection-actions.js'
import { selectionText } from './selection-messages.js'
import { viewMenuFor } from './viewport-menu.js'

test('BIM 视口右键菜单：四项视图动作与结构视口同序', () => {
  const bim = viewMenuFor()
  const requested = new Set(bim.map((item) => item.action))
  const structOrder = structViewMenuFor()
    .map((item) => item.action)
    .filter((action) => requested.has(action))

  assert.deepEqual(
    bim.map((item) => item.action),
    structOrder,
    '顺序必须与结构三维视口 viewMenuFor() 一致（反选 → 隔离选中 → 隐藏选中 → 显示全部）',
  )
  assert.deepEqual(bim.map((item) => item.action), [
    'invert-selection',
    'isolate-selection',
    'hide-selected',
    'show-all',
  ])
})

test('BIM 视口右键菜单：中英文文案可用且顺序一致', () => {
  const items = viewMenuFor()
  assert.deepEqual(
    items.map((item) => selectionText(item.labelKey, {}, { locale: 'zh-CN' })),
    ['反选', '隔离选中', '隐藏选中', '显示全部'],
  )
  assert.deepEqual(
    items.map((item) => selectionText(item.labelKey, {}, { locale: 'en-US' })),
    ['Invert selection', 'Isolate selected', 'Hide selected', 'Show all'],
  )
})
