/**
 * 「结果」页分组契约的单元测试（node --test）。
 *
 * 用户裁决（2026-11-24，2026-11-25 增「原始模型」，P72 增放大/着色，
 * 2026-12-05 二次裁决「变形按钮 + 统一阶次 / 步下拉」）把结果页命令 + 下拉按
 * **物理量**拆成五组：
 *
 * | 分组 | 成员 |
 * |---|---|
 * | 变形与模态 | 变形按钮、统一阶次 / 步下拉、放大、着色、原始构形 |
 * | 框架内力 | 弯矩 M_y / M_z、剪力 V_y / V_z、轴力 N、扭矩 T |
 * | 框架应力 | 轴向应力 / y 向剪应力 / z 向剪应力 / 冯米斯应力 |
 * | 面应力 | 面应力（壳 / 膜面内应力） |
 * | 输出 | 结果表、报告…（本轮不变） |
 * | 工况 | 工况 / 组合下拉（workbench，跨包，不在本测试范围） |
 *
 * bio-ui 的组顺序 = 组内**最小 order**（见 `ribbon.ts` 的 `orderedGroups`），
 * 所以这里同时钉住"组名/成员"和"组序"，防止以后调 order 把「面应力」排到
 * 「框架应力」前面。命令分散在两个模块（静态视图 vs 数据依赖的统一下拉），
 * 测试把两边合并后按功能区真实规则分组。
 */
import assert from 'node:assert/strict'
import test from 'node:test'

import { translate } from './i18n.js'
import { createModeCommands } from './mode-commands.js'
import { createResultCommands } from './view-commands.js'

/** 结果页最小 store 替身：视图/阶次可写，modal 由各测试覆盖。 */
function createStore(initial = {}) {
  return {
    resultView: 'deformation',
    modal: null,
    modeOrder: 1,
    buckling: null,
    ...initial,
    setResultView(view) {
      this.resultView = view
    },
    setModeOrder(order) {
      this.modeOrder = order
    },
  }
}

/** 按功能区规则分组：**稳定组 id** → 成员 id（保持注册顺序），组序取组内最小 order。 */
function groupOf(commands) {
  const groups = new Map()
  for (const command of commands) {
    const list = groups.get(command.group)
    if (list === undefined) groups.set(command.group, [command])
    else list.push(command)
  }
  return {
    names: [...groups.keys()],
    ids: (name) => (groups.get(name) ?? []).map((command) => command.id),
    rank: (name) => Math.min(...(groups.get(name) ?? []).map((command) => command.order)),
  }
}

/**
 * 结果页全部命令（静态视图命令 + 振型命令组，两模块合并）。
 *
 * 按 **order 排序**后再分组：两模块各自 append（变形按钮 / 放大 / 着色在
 * `createResultCommands` 里，统一下拉在 `createModeCommands` 里），注册数组的
 * 拼接顺序并不等于功能区真实顺序——bio-ui 的 `orderedGroups` 按 order 排。
 * 这里按平台规则排一次，断言才钉的是「组内 order 递增」，而不是模块拼接顺序。
 */
function resultCommands() {
  const store = createStore()
  const mode = createModeCommands({ store })
  return [...createResultCommands({ store }), ...mode.commands].sort(
    (left, right) => left.order - right.order,
  )
}

test('结果页分组：四个物理量组 id 与成员集合', () => {
  const grouped = groupOf(resultCommands())

  assert.equal(grouped.names.includes('deformation'), true)
  assert.equal(grouped.names.includes('internal-force'), true)
  assert.equal(grouped.names.includes('stress'), true)
  assert.equal(grouped.names.includes('frame-stress'), true)
  // 旧实现把所有视图命令都放在「显示」；拆分后不能留残余。
  assert.equal(grouped.names.includes('display'), false)

  assert.deepEqual(new Set(grouped.ids('deformation')), new Set([
    // 2026-12-05 二次裁决：变形是按钮（变形族），振型由统一下拉切换；
    // 独立振型按钮与「变形 / 振型」下拉都不存在。
    'struct.result.deformation',
    'struct.result.mode-order',
    'struct.result.scale-mode',
    'struct.result.contour',
    'struct.result.undeformed',
  ]))
  assert.deepEqual(new Set(grouped.ids('internal-force')), new Set([
    'struct.result.moment-my',
    'struct.result.moment-mz',
    'struct.result.shear-y',
    'struct.result.shear-z',
    'struct.result.axial',
    'struct.result.torsion',
  ]))
  assert.deepEqual(new Set(grouped.ids('stress')), new Set(['struct.result.stress']))
  assert.deepEqual(
    new Set(grouped.ids('frame-stress')),
    new Set([
      'struct.result.frame-stress.axial',
      'struct.result.frame-stress.shear-y',
      'struct.result.frame-stress.shear-z',
      'struct.result.frame-stress.von-mises',
    ]),
  )
  assert.deepEqual(new Set(grouped.ids('output')), new Set([
    'struct.result.table',
    'struct.result.report',
  ]))
  // 显示名从词条读（不硬编码语言）。
  const commands = resultCommands()
  const labelOf = (group) => {
    const command = commands.find((item) => item.group === group)
    assert.ok(command !== undefined, `缺少 ${group} 组命令`)
    return command.groupLabel()
  }
  assert.equal(labelOf('deformation'), translate('zh-CN', 'struct.group.deformation'))
  assert.equal(labelOf('internal-force'), translate('zh-CN', 'struct.group.internal-force'))
  assert.equal(labelOf('stress'), translate('zh-CN', 'struct.group.stress'))
  assert.equal(labelOf('frame-stress'), translate('zh-CN', 'struct.group.frameStress'))
  assert.equal(labelOf('output'), translate('zh-CN', 'struct.group.output'))
})

test('结果页分组顺序：变形与模态 → 框架内力 → 框架应力 → 面应力 → 输出（跨包工况 90 排最后）', () => {
  const grouped = groupOf(resultCommands())
  assert.deepEqual(grouped.names, ['deformation', 'internal-force', 'frame-stress', 'stress', 'output'])
  const ranks = grouped.names.map((name) => grouped.rank(name))
  const commands = resultCommands()
  const labelOf = (group) => {
    const command = commands.find((item) => item.group === group)
    assert.ok(command !== undefined, `缺少 ${group} 组命令`)
    return command.groupLabel()
  }
  // P313 删除「原始」后，变形与模态组从「变形」的 order 10 起；
  // 需求 10 起「面应力」排到「框架应力」（31–34）之后，取 35。
  assert.deepEqual(ranks, [10, 20, 31, 35, 40])
  // 中文分组名按需求 10 改名（英文由 `messages.js` 成对提供）。
  assert.equal(labelOf('internal-force'), '框架内力')
  assert.equal(labelOf('stress'), '面应力')
  // 组序必须严格递增；相等/逆序都会让功能区换位置。
  assert.deepEqual(ranks, [...ranks].sort((a, b) => a - b))
  assert.equal(new Set(ranks).size, ranks.length, '组最小 order 不能相同')
})

test('结果页每组内部 order 递增，且不跨组重复', () => {
  const all = resultCommands()
  const seen = new Set()
  const byGroup = new Map()
  for (const command of all) {
    assert.equal(seen.has(command.order), false, `order ${command.order} 重复（${command.id}）`)
    seen.add(command.order)
    const list = byGroup.get(command.group) ?? []
    list.push(command.order)
    byGroup.set(command.group, list)
  }
  for (const [group, orders] of byGroup) {
    assert.deepEqual(orders, [...orders].sort((a, b) => a - b), `${group} 组内 order 必须递增`)
  }
})
