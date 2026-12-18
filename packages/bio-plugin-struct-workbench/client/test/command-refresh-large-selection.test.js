/**
 * 大选集（全选数万对象）下工作台命令可用性刷新回归。
 *
 * 真实 GJY-ZJ 全选 15 万对象时曾出现秒~分钟级卡顿：
 *  - 指定命令 `positiveIds` 用 `includes` 去重（O(N²)）；
 *  - 变换命令 `selectedMemberIds` / `selectedNodeIds` 同样 `includes` 去重；
 *  - 荷载命令的目标解析对每个选中结点线性 `findNode`（O(N²)）+ `pushJoint`
 *    用 `includes` 去重 + 为每条被跳过对象构造提示文案。
 *
 * 这里用 12,000 构件 + 24,000 结点的合成文档跑一遍 assign / transform /
 * apply-load 三条命令族的 `enabled` / `disabledReason`，钉住两件事：
 *  1. 全选时按钮的启用结果仍然正确（框架 / 变换 / 荷载可用，面 / 体块禁用）；
 *  2. 一次完整刷新在合理时间内完成（旧实现会远超这个预算）。
 */
import assert from 'node:assert/strict'
import { test } from 'node:test'

import { performance } from 'node:perf_hooks'

import { createAssignCommands } from '../assign-commands.js'
import { createApplyLoadCommands } from '../index.js'
import { createTransformCommands } from '../transform-commands.js'

const MEMBER_COUNT = 12_000

function largeDocument() {
  const joints = []
  const members = []
  for (let index = 1; index <= MEMBER_COUNT; index += 1) {
    const start = 2 * index - 1
    const end = 2 * index
    joints.push({ id: start, coords: [index, 0, 0] }, { id: end, coords: [index, 1, 0] })
    members.push({ id: index, kind: 'frame', joints: [start, end] })
  }
  return { members, joints, groups: [] }
}

test('大选集：全选时命令可用性刷新结果正确且不退化回 O(N²) 卡顿', () => {
  const document = largeDocument()
  const memberIds = document.members.map((member) => member.id)
  const nodeIds = document.joints.map((joint) => joint.id)
  const store = {
    state: {
      document,
      selection: { kind: 'member', id: memberIds.at(-1) },
      selectionSet: { members: memberIds, nodes: nodeIds },
      locked: false,
      solving: false,
    },
    subscribe: () => () => {},
    refresh() {},
  }
  const api = { notify() {}, shell: { ribbon: { refresh() {} } } }
  const source = {
    document: () => document,
    transform() {},
    clone() {},
    array() {},
    mirror() {},
    saveLoad() {},
    savePattern() {},
    applyLoad() {},
  }
  const commands = [
    ...createAssignCommands({ api, source, store }).commands,
    ...createTransformCommands({ api, source, store }).commands,
    ...createApplyLoadCommands({ api, source, store }),
  ]

  const started = performance.now()
  const states = new Map()
  for (const command of commands) {
    const enabled = typeof command.enabled === 'function' ? command.enabled() : true
    if (enabled === false && typeof command.disabledReason === 'function') {
      command.disabledReason()
    }
    states.set(command.id, enabled !== false)
  }
  const elapsed = performance.now() - started

  // 语义：全选框架后，框架指定 / 变换 / 框架荷载启用，面 / 体块命令禁用。
  assert.equal(states.get('struct.assign.frame-section'), true)
  assert.equal(states.get('struct.assign.frame-releases'), true)
  assert.equal(states.get('struct.assign.surface-section'), false)
  assert.equal(states.get('struct.assign.solid-section'), false)
  assert.equal(states.get('struct.assign.node-axes'), true, '全选结点也可指定结点属性')
  assert.equal(states.get('struct.model.transform.translate'), true)
  assert.equal(states.get('struct.model.transform.copy'), true)
  assert.equal(states.get('struct.load.apply.frame'), true)
  assert.equal(states.get('struct.load.apply.nodal'), true, '结点都是框架端点，节点荷载可用')
  assert.equal(states.get('struct.load.apply.surface'), false, '没有面构件')
  // 旧实现（O(N²) 去重 + 逐结点线性查找）在 3.6 万对象上会远超这个预算。
  assert.ok(
    elapsed < 3000,
    `全选 3.6 万对象的命令刷新应在 3000ms 内，实际 ${elapsed.toFixed(1)}ms`,
  )
})
