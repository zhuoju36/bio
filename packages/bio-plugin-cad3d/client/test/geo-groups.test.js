/**
 * 编组（P212）纯函数测试：补丁 / 成员 / 选择扩展 / 复制改名 / 启用规则 / 命令表。
 *
 * 不碰 DOM/网络：把文档与选择状态直接喂给纯函数。命令表只断言 id/标题/分组与
 * 启用原因，动作由 index 注入（真机验收覆盖对话框与一条 undo）。
 */

import assert from 'node:assert/strict'
import { test } from 'node:test'

import { selectionSpecReason } from '../geo-command-session.js'
import {
  GROUP_COMMAND_IDS,
  GROUP_COPY_SUFFIX,
  GROUP_NAME_MAX_LENGTH,
  copyGroupName,
  copyGroupNameMap,
  createGeoGroupCommands,
  expandSelectionByGroup,
  groupMembers,
  groupNameOf,
  groupNamesInDocument,
  groupNamesOf,
  groupOf,
  groupPatch,
  groupSelectionReason,
  isValidGroupName,
  normalizeGroupName,
  renameGroupStylesForCopy,
  selectGroupReason,
  suggestGroupName,
  ungroupPatch,
  ungroupSelectionReason,
} from '../geo-groups.js'

const LAYER = { id: 'ly-1', name: '默认图层', visible: true, locked: false, order: 0 }

function makeDocument(objects, layer = LAYER) {
  return {
    format: 'bio-arch',
    version: 2,
    units: 'm',
    tolerance: 1e-6,
    layers: [layer],
    currentLayerId: layer.id,
    counters: { point: 10, curve: 10, surface: 10, mesh: 0, layer: 1 },
    objects,
  }
}

function point(id, position, style) {
  return {
    kind: 'point',
    id,
    layerId: 'ly-1',
    point: position,
    ...(style === undefined ? {} : { style }),
  }
}

function fixture() {
  return makeDocument([
    point('pt-1', [0, 0, 0], { group: '组A', color: '#112233' }),
    point('pt-2', [1, 0, 0], { group: '组A' }),
    { kind: 'line', id: 'cv-1', layerId: 'ly-1', start: 'pt-1', end: 'pt-2' },
    point('pt-3', [2, 0, 0], { group: '组B' }),
    point('pt-4', [3, 0, 0]),
  ])
}

function selectionState(document, ids) {
  return {
    document,
    loaded: true,
    busy: false,
    selectedId: ids[0] ?? null,
    selectedIds: [...ids],
    selectedLayerId: null,
  }
}

test('组名校验：1–64 字符、trim、控制字符与空值都拒绝', () => {
  assert.equal(isValidGroupName('组A'), true)
  assert.equal(isValidGroupName('  组A  '), true)
  assert.equal(isValidGroupName(''), false)
  assert.equal(isValidGroupName('   '), false)
  assert.equal(isValidGroupName(42), false)
  assert.equal(isValidGroupName('a\u0000b'), false)
  assert.equal(isValidGroupName('x'.repeat(GROUP_NAME_MAX_LENGTH)), true)
  assert.equal(isValidGroupName('x'.repeat(GROUP_NAME_MAX_LENGTH + 1)), false)
  assert.equal(normalizeGroupName(' 组A '), '组A')
  assert.equal(normalizeGroupName('   '), null)
})

test('groupNameOf：缺 style / 空串 / 非字符串都视为无组', () => {
  assert.equal(groupNameOf({ style: { group: '组A' } }), '组A')
  assert.equal(groupNameOf({ style: { group: ' 组A ' } }), '组A')
  assert.equal(groupNameOf({ style: { group: '' } }), '')
  assert.equal(groupNameOf({ style: { group: 7 } }), '')
  assert.equal(groupNameOf({}), '')
  assert.equal(groupNameOf(null), '')
})

test('groupMembers：按文档顺序返回整组成员，空串/非法名/坏文档返回空', () => {
  const document = fixture()
  assert.deepEqual(groupMembers(document, '组A'), ['pt-1', 'pt-2'])
  assert.deepEqual(groupMembers(document, ' 组B '), ['pt-3'])
  assert.deepEqual(groupMembers(document, ''), [])
  assert.deepEqual(groupMembers(document, '不存在'), [])
  assert.deepEqual(groupMembers(null, '组A'), [])
})

test('groupNamesOf / groupOf：共同组、混合组、无组', () => {
  const document = fixture()
  assert.deepEqual(groupNamesOf(['pt-1', 'pt-2'], document), ['组A'])
  assert.deepEqual(groupNamesOf(['pt-1', 'pt-3'], document), ['组A', '组B'])
  assert.deepEqual(groupNamesOf([], document), [])
  assert.deepEqual(groupNamesOf(['pt-4', '缺失'], document), [])
  assert.equal(groupOf(['pt-1', 'pt-2'], document), '组A')
  assert.equal(groupOf(['pt-1', 'pt-3'], document), null)
  assert.equal(groupOf(['pt-4'], document), null)
  assert.deepEqual(groupNamesInDocument(document), ['组A', '组B'])
})

test('expandSelectionByGroup：命中成员即整组、保留非组成员、按文档顺序补成员', () => {
  const document = fixture()
  assert.deepEqual(expandSelectionByGroup(document, ['pt-2']), ['pt-2', 'pt-1'])
  assert.deepEqual(expandSelectionByGroup(document, ['cv-1']), ['cv-1'])
  assert.deepEqual(expandSelectionByGroup(document, ['pt-1', 'cv-1']), ['pt-1', 'cv-1', 'pt-2'])
  assert.deepEqual(expandSelectionByGroup(document, ['pt-1', 'pt-1', '缺失']), ['pt-1', 'pt-2'])
  assert.deepEqual(expandSelectionByGroup(null, ['pt-1']), [])
})

test('groupPatch：每个对象一条 style 补丁；坏名/空选择/坏文档给可操作错误', () => {
  const document = fixture()
  const built = groupPatch(document, ['pt-1', 'pt-2', '缺失', 'pt-1'], '新组')
  assert.equal(built.ok, true)
  assert.equal(built.name, '新组')
  assert.equal(built.count, 2)
  assert.deepEqual(built.ids, ['pt-1', 'pt-2'])
  assert.deepEqual(built.patches, [
    { id: 'pt-1', patch: { style: { group: '新组' } } },
    { id: 'pt-2', patch: { style: { group: '新组' } } },
  ])
  // trim 后再写，存储里不会出现前后空白两种“看起来一样”的组名。
  assert.equal(groupPatch(document, ['pt-1'], ' 新组 ').name, '新组')
  assert.equal(groupPatch(document, ['pt-1'], '').ok, false)
  assert.match(groupPatch(document, ['pt-1'], '').message, /1–64/)
  assert.equal(groupPatch(document, [], '组A').ok, false)
  assert.match(groupPatch(document, [], '组A').message, /先选择/)
  assert.equal(groupPatch(null, ['pt-1'], '组A').ok, false)
  assert.match(groupPatch(null, ['pt-1'], '组A').message, /尚未加载/)
})

test('ungroupPatch：只给确实有组的对象写空串墓碑，没有组就不产生 undo', () => {
  const document = fixture()
  const built = ungroupPatch(document, ['pt-1', 'pt-4', 'pt-3', '缺失'])
  assert.equal(built.ok, true)
  assert.equal(built.count, 2)
  assert.deepEqual(built.ids, ['pt-1', 'pt-3'])
  assert.deepEqual(built.names, ['组A', '组B'])
  assert.deepEqual(built.patches, [
    { id: 'pt-1', patch: { style: { group: '' } } },
    { id: 'pt-3', patch: { style: { group: '' } } },
  ])
  const none = ungroupPatch(document, ['pt-4'])
  assert.equal(none.ok, false)
  assert.match(none.message, /都不在组里/)
  assert.equal(ungroupPatch(null, ['pt-1']).ok, false)
})

test('suggestGroupName：跳过已占用的「组 N」', () => {
  const document = makeDocument([
    point('pt-1', [0, 0, 0], { group: '组 1' }),
    point('pt-2', [1, 0, 0], { group: '组 3' }),
  ])
  assert.equal(suggestGroupName(document), '组 2')
  const empty = makeDocument([])
  assert.equal(suggestGroupName(empty), '组 1')
  assert.equal(suggestGroupName(null), '组 1')
})

test('copyGroupName：后缀避免与原组合并、重名递增、大小写不敏感、超长截断', () => {
  const document = fixture()
  assert.equal(copyGroupName(document, '组A'), `组A${GROUP_COPY_SUFFIX}`)
  assert.equal(copyGroupName(document, '组A'), `组A${GROUP_COPY_SUFFIX}`)
  assert.equal(copyGroupName(document, ''), null)
  const withCopy = makeDocument([
    point('pt-1', [0, 0, 0], { group: `组A${GROUP_COPY_SUFFIX}` }),
    point('pt-2', [1, 0, 0], { group: `组A（副本 2）` }),
  ])
  assert.equal(copyGroupName(withCopy, '组A'), `组A（副本 3）`)
  const longName = 'x'.repeat(GROUP_NAME_MAX_LENGTH)
  const longCopy = copyGroupName(makeDocument([]), longName)
  assert.equal(longCopy.length, GROUP_NAME_MAX_LENGTH)
  assert.ok(longCopy.endsWith(GROUP_COPY_SUFFIX))
  const map = copyGroupNameMap(document, ['组A', '组B', '组A'])
  assert.equal(map.size, 2)
  assert.equal(map.get('组B'), `组B${GROUP_COPY_SUFFIX}`)
})

test('renameGroupStylesForCopy：保留其它样式字段、无组 spec 不动', () => {
  const document = fixture()
  const specs = [
    { kind: 'point', point: [0, 0, 0], style: { color: '#ff0000', group: '组A', name: '梁' } },
    { kind: 'point', point: [1, 0, 0], style: { color: '#00ff00' } },
    { kind: 'point', point: [2, 0, 0] },
    { kind: 'point', point: [3, 0, 0], style: { group: '组B' } },
  ]
  const renamed = renameGroupStylesForCopy(document, specs)
  assert.deepEqual(renamed[0].style, {
    color: '#ff0000',
    group: `组A${GROUP_COPY_SUFFIX}`,
    name: '梁',
  })
  assert.deepEqual(renamed[1].style, { color: '#00ff00' })
  assert.deepEqual(renamed[2], { kind: 'point', point: [2, 0, 0] })
  assert.deepEqual(renamed[3].style, { group: `组B${GROUP_COPY_SUFFIX}` })
  // 不改原数组（纯函数），以后二级调用不会踩到共享对象。
  assert.equal(specs[0].style.group, '组A')
  assert.deepEqual(renameGroupStylesForCopy(document, []), [])
})

test('启用规则：编组要 ≥2 个可编辑对象、取消编组/选择同组要真的有组', () => {
  const document = fixture()
  assert.match(String(groupSelectionReason(selectionState(document, ['pt-1']))), /至少 2/)
  assert.equal(groupSelectionReason(selectionState(document, [])), '先选择至少 2 个几何对象再编组。')
  assert.equal(groupSelectionReason(selectionState(document, ['pt-1', 'cv-1'])), null)
  assert.match(
    String(groupSelectionReason({ ...selectionState(document, ['pt-1', 'pt-2']), loaded: false })),
    /尚未加载/,
  )
  assert.equal(ungroupSelectionReason(selectionState(document, ['pt-1'])), null)
  assert.match(ungroupSelectionReason(selectionState(document, ['pt-4'])), /都不在组里/)
  assert.equal(selectGroupReason(selectionState(document, ['pt-1'])), null)
  assert.match(selectGroupReason(selectionState(document, ['pt-4'])), /都不在组里/)
  assert.match(
    selectGroupReason(selectionState(document, [])),
    /先选择组内任一对象/,
  )
})

test('编组命令表：三条命令的 id/分组/启用原因与失败上报', async () => {
  const document = fixture()
  const reports = []
  const actions = {
    dialog: () => ({ ok: true }),
    ungroup: () => ({ ok: true }),
    selectGroup: () => {
      throw new Error('选择同组失败')
    },
  }
  const commands = createGeoGroupCommands({
    getState: () => selectionState(document, ['pt-1']),
    notify: (message) => reports.push(message),
    actions,
  })
  assert.deepEqual(
    commands.map((command) => command.id),
    [GROUP_COMMAND_IDS.group, GROUP_COMMAND_IDS.ungroup, GROUP_COMMAND_IDS.selectGroup],
  )
  assert.deepEqual(
    commands.map((command) => command.title),
    ['编组…', '取消编组', '选择同组'],
  )
  assert.equal(commands.every((command) => command.group === 'cad3d-edit'), true)
  // C1：可用性只看 loaded/busy，选择写在 selection 元数据里；编组只选 1 个
  // 对象时按钮仍可点，进入选择阶段后会要求至少 2 个。
  assert.equal(commands.every((command) => command.enabled() === true), true)
  assert.equal(commands.every((command) => command.disabledReason() === ''), true)
  assert.equal(commands[0].selection.min, 2)
  assert.equal(commands[0].selection.action, '编组')
  assert.equal(commands[1].selection.action, '取消编组')
  assert.equal(commands[2].selection.action, '选择同组')
  assert.equal(typeof commands[1].selection.check, 'function')
  assert.equal(typeof commands[2].selection.check, 'function')
  await commands[2].run()
  assert.deepEqual(reports, ['选择同组失败'])
})

test('编组选择元数据：无选择也可用，组员 check 在选择阶段拒绝无组对象', () => {
  const document = fixture()
  const commands = createGeoGroupCommands({
    getState: () => selectionState(document, []),
    notify: () => {},
    actions: { dialog: () => ({ ok: true }), ungroup: () => ({ ok: true }), selectGroup: () => ({ ok: true }) },
  })
  assert.equal(commands.every((command) => command.enabled() === true), true)

  const byId = (id) => commands.find((command) => command.id === id)
  const ungroup = byId(GROUP_COMMAND_IDS.ungroup)
  const state = selectionState(document, [])
  // pt-1 在「组A」里：通过；pt-4 没有组：拒绝并要求重选。
  assert.equal(selectionSpecReason(state, ['pt-1'], ungroup.selection), null)
  assert.match(
    selectionSpecReason(state, ['pt-4'], ungroup.selection),
    /不在任何组里/,
  )
  assert.match(
    selectionSpecReason(state, [], byId(GROUP_COMMAND_IDS.group).selection),
    /请选择几何对象/,
  )
  assert.match(
    selectionSpecReason(state, ['pt-1'], byId(GROUP_COMMAND_IDS.group).selection),
    /至少选择 2 个/,
  )
})
