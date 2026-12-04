/**
 * 框架 / 面页签的分组槽位（需求 3）契约测试。
 *
 * 用户裁决：「第一个分组是截面，第二个是绘制，第三个是指定，第四个是视图」。
 * 功能区按**组内最小 order** 排组，所以槽位必须严格递增；与注册先后无关。
 */
import assert from 'node:assert/strict'
import { test } from 'node:test'

import {
  ASSIGN_GROUP_ORDER,
  OBJECT_TAB_GROUP_ORDER,
  SECTION_GROUP_ORDER,
  VIEW_GROUP_ORDER,
  VIEW_RELEASES_ORDER,
} from '../object-tab-order.js'
import { createAssignCommands } from '../assign-commands.js'

test('分组槽位表：截面 10 → 绘制 20 → 指定 30 → 视图 40', () => {
  assert.deepEqual(
    [
      OBJECT_TAB_GROUP_ORDER.section,
      OBJECT_TAB_GROUP_ORDER.draw,
      OBJECT_TAB_GROUP_ORDER.assign,
      OBJECT_TAB_GROUP_ORDER.view,
    ],
    [10, 20, 30, 40],
  )
  assert.equal(SECTION_GROUP_ORDER, 10)
  assert.equal(ASSIGN_GROUP_ORDER, 30)
  assert.equal(VIEW_GROUP_ORDER, 40)
  // 「释放」开关排在视口侧框架显示（40–42）与局部轴（43）之后
  assert.ok(VIEW_RELEASES_ORDER > 43 && VIEW_RELEASES_ORDER < 100)
})

test('指定组全部落在 30–39：排在绘制之后、视图之前（框架 / 面两个页签一致）', () => {
  const store = {
    state: { document: { members: [], joints: [] }, selectionSet: {}, selection: null },
  }
  const { commands } = createAssignCommands({
    api: { notify: () => {}, openDialog: () => {} },
    source: {},
    store,
  })
  for (const tab of ['frames', 'surfaces']) {
    const group = commands.filter(
      (command) => command.tab === tab && command.group === 'assign' && command.tab === tab,
    )
    assert.ok(group.length > 0, `${tab} 应有指定命令`)
    for (const command of group) {
      assert.ok(
        command.order >= ASSIGN_GROUP_ORDER && command.order < VIEW_GROUP_ORDER,
        `${tab}/${command.id} 的 order=${command.order} 应落在 30–39`,
      )
    }
    const min = Math.min(...group.map((command) => command.order))
    assert.equal(min, ASSIGN_GROUP_ORDER, `${tab} 指定组最小 order 应为 30`)
  }
})
