/**
 * 对象页签（节点 / 框架 / 面 / 体块 / 连接）命令契约：五组、顺序、选中过滤、
 * 空选 / 求解中禁用原因、锁定态允许打开查看、run 打开哪个对话框。
 *
 * 这些是用户能看见的决策点：按钮在不在、灰不灰、为什么灰、点了开哪个窗口。
 * 数据写入本身由对话框测试与 p137/p349 真机验收覆盖。
 */
import assert from 'node:assert/strict'
import { test } from 'node:test'

import {
  OBJECT_TABS,
  assignSelectionOf,
  assignDisabledReason,
  createAssignCommands,
} from '../assign-commands.js'
import { createStubDocument } from './dom-stub.js'
import { sampleDocumentV6, v7Fixture } from './fixtures.js'


test('对象页签每条命令都有 SVG 图标，且不是"标题首字"占位', () => {
  const { commands } = createAssignCommands({
    api: createApi().api,
    source: { document: () => commandDocument(), saveLoad() {}, savePattern() {}, applyLoad() {} },
    store: createStore({ selectionSet: { members: [1, 5, 6], nodes: [8] } }),
  })
  const icons = commands.map((command) => command.icon)
  for (const [index, icon] of icons.entries()) {
    assert.match(icon, /^<svg /, `${EXPECTED_COMMANDS[index]} 缺图标`)
    assert.match(icon, /stroke="currentColor"/)
  }
  assert.ok(new Set(icons).size >= 10, '至少 10 种不同图形，不能全是同一个图标')
})

const EXPECTED_COMMANDS = [
  'struct.assign.node-axes',
  'struct.assign.node-constraints',
  'struct.assign.joint-spring',
  'struct.assign.joint-mass',
  'struct.assign.node-coordinates',
  'struct.assign.frame-section',
  'struct.assign.cable-section',
  'struct.assign.cable-prestrain',
  'struct.assign.frame-releases',
  'struct.assign.frame-orientation',
  'struct.assign.frame-segments',
  'struct.assign.frame-taper',
  'struct.assign.frame-reverse-connection',
  'struct.assign.surface-section',
  'struct.assign.surface-thickness',
  'struct.assign.surface-behavior',
  'struct.assign.surface-reverse-axes',
  'struct.assign.solid-section',
  'struct.assign.solid-analysis-hint',
  'struct.assign.link-stiffness',
]

/** 一份用来测命令的文档：框架 + 面 + 体块 + 支座 + 连接。 */
function commandDocument() {
  // 先用 v6 形状组装（含面 / 体块 / 支座 / 连接），最后一次性构造 v7 夹具。
  const document = sampleDocumentV6()
  document.members = [
    ...document.members,
    {
      id: 5,
      kind: 'surface',
      name: 'S1',
      sectionId: 60,
      materialId: 20,
      corners: [
        [0, 0, 4],
        [6, 0, 4],
        [6, 6, 4],
        [0, 6, 4],
      ],
    },
    {
      id: 6,
      kind: 'solid',
      name: 'V1',
      materialId: 20,
      vertices: [
        [0, 0, 0],
        [1, 0, 0],
        [1, 1, 0],
        [0, 1, 0],
        [0, 0, 1],
        [1, 0, 1],
        [1, 1, 1],
        [0, 1, 1],
      ],
    },
  ]
  document.surfaceSections = [{ id: 60, name: '面 150', params: { thickness: 0.15 } }]
  document.supports = [
    { id: 8, target: { kind: 'member-end', member: 1, end: 'i' }, preset: 'fixed' },
  ]
  document.links = [
    {
      id: 12,
      positions: [
        [6, 0, 4],
        [6, 0, 3.999],
      ],
      stiffness: [0, 0, 1e6, 0, 0, 0],
    },
  ]
  return v7Fixture(document)
}

function createStore({ document = commandDocument(), selection, selectionSet, ...overrides }) {
  return {
    state: {
      document,
      selection: selection ?? null,
      selectionSet: selectionSet ?? { members: [], nodes: [] },
      locked: false,
      solving: false,
      api: {},
      ...overrides,
    },
    refresh() {},
  }
}

function createApi(options = {}) {
  const opened = []
  const messages = []
  const doc = createStubDocument()
  return {
    opened,
    messages,
    doc,
    openDialog(options) {
      opened.push(options)
      const root = doc.createElement('div')
      const body = doc.createElement('div')
      const footer = doc.createElement('footer')
      root.append(body, footer)
      return {
        root,
        body,
        footer,
        setDescription() {},
        setError() {},
        setBusy() {},
        focusInitial() {},
        setOnSubmit() {},
        close() {},
      }
    },
    notify(message) {
      messages.push(message)
    },
    ...(typeof options.fetch === 'function' ? { fetch: options.fetch } : {}),
  }
}

function commandsOf(store, options = {}) {
  const api = createApi(options)
  const commands = createAssignCommands({ api, source: {}, store }).commands
  const byId = new Map(commands.map((command) => [command.id, command]))
  return { api, commands, byId }
}

test('对象页签：注册 20 条命令，五组各归对应页签，顺序与组标题稳定', () => {
  const { commands } = commandsOf(createStore({}))
  assert.deepEqual(
    commands.map((command) => command.id),
    EXPECTED_COMMANDS,
  )
  // P349：每组独占一个对象页签；P14：「指定截面」并入「指定」组。
  const tabOf = (id) => {
    if (id.startsWith('struct.assign.node-') || id.startsWith('struct.assign.joint-')) {
      return OBJECT_TABS.nodes
    }
    if (id.startsWith('struct.assign.frame-') || id.startsWith('struct.assign.cable-')) {
      return OBJECT_TABS.frames
    }
    if (id.startsWith('struct.assign.surface-')) return OBJECT_TABS.surfaces
    if (id.startsWith('struct.assign.solid-')) return OBJECT_TABS.solids
    return OBJECT_TABS.links
  }
  for (const command of commands) {
    assert.equal(command.tab, tabOf(command.id), `${command.id} 页签`)
    assert.ok(['assign.nodes', 'assign'].includes(command.group), `${command.id} 分组`)
  }
  assert.equal(commands.find((command) => command.id === 'struct.assign.node-axes').groupLabel(), '指定')
  assert.equal(commands.find((command) => command.id === 'struct.assign.frame-section').groupLabel(), '指定')
  assert.equal(commands.find((command) => command.id === 'struct.assign.frame-taper').groupLabel(), '指定')
  assert.equal(commands.find((command) => command.id === 'struct.assign.surface-section').groupLabel(), '指定')
  assert.equal(commands.find((command) => command.id === 'struct.assign.solid-analysis-hint').groupLabel(), '指定')
  assert.equal(commands.find((command) => command.id === 'struct.assign.link-stiffness').groupLabel(), '指定')
  assert.equal(commands.find((command) => command.id === 'struct.assign.node-coordinates').order, 14)
  // 弹簧与支座相邻：同在节点页「指定」组，order 紧接支座。
  const support = commands.find((command) => command.id === 'struct.assign.node-constraints')
  const spring = commands.find((command) => command.id === 'struct.assign.joint-spring')
  assert.equal(spring.tab, OBJECT_TABS.nodes)
  assert.equal(spring.group, 'assign.nodes')
  assert.equal(spring.title(), '节点弹簧')
  assert.equal(spring.order, support.order + 1)
  const mass = commands.find((command) => command.id === 'struct.assign.joint-mass')
  assert.equal(mass.tab, OBJECT_TABS.nodes)
  assert.equal(mass.group, 'assign.nodes')
  assert.equal(mass.title(), '附加质量')
  assert.equal(mass.order, spring.order + 1)
  // 需求 3：指定组从 30 起排（绘制组占 20），组内「指定截面」仍是最小 order。
  assert.equal(commands.find((command) => command.id === 'struct.assign.frame-section').order, 30)
  assert.equal(commands.find((command) => command.id === 'struct.assign.frame-taper').order, 35)
  assert.equal(commands.find((command) => command.id === 'struct.assign.frame-reverse-connection').order, 36)
  assert.equal(commands.find((command) => command.id === 'struct.assign.surface-section').order, 30)
  assert.equal(commands.find((command) => command.id === 'struct.assign.surface-reverse-axes').order, 33)
  assert.equal(commands.find((command) => command.id === 'struct.assign.solid-section').order, 40)
  assert.equal(commands.find((command) => command.id === 'struct.assign.solid-analysis-hint').order, 41)
  assert.equal(commands.find((command) => command.id === 'struct.assign.link-stiffness').order, 50)
})

test('P14：框架 / 面的「指定截面」在「指定」组第一个，且是大按钮；其余仍是 small', () => {
  const { commands } = commandsOf(createStore({}))
  for (const tab of [OBJECT_TABS.frames, OBJECT_TABS.surfaces]) {
    const group = commands
      .filter((command) => command.tab === tab && command.group === 'assign')
      .sort((a, b) => a.order - b.order)
    assert.ok(group.length >= 3, `${tab} 的指定组应有多个命令`)
    assert.ok(group[0].id.endsWith('-section'), `${tab} 的指定组首位应是指定截面`)
    assert.equal(group[0].size, 'large', `${tab} 的指定截面应是大按钮`)
    for (const command of group.slice(1)) {
      // 索截面（P4-A）与框架截面同为"指定截面"动作，也允许大按钮。
      if (command.id.endsWith('-section')) continue
      assert.equal(command.size, 'small', `${command.id} 应保持小按钮`)
    }
    // 需求 3：框架 / 面页签的分组顺序固定为 截面(10) → 绘制(20) → 指定(30)。
    // 指定组从 30 起，排在绘制之后；视图按钮组已移到视图页签。
    assert.ok(
      group[0].order >= 30 && group[0].order < 40,
      `${tab} 的指定组应落在 30–39（绘制之后）`,
    )
  }
})

test('指定页：空选时每条命令都禁用，并给出"先选择…"的可读原因', () => {
  const { byId } = commandsOf(createStore({}))
  for (const command of byId.values()) {
    assert.equal(command.enabled(), false, `${command.id} 空选应禁用`)
    const reason = command.disabledReason()
    assert.equal(typeof reason, 'string')
    assert.ok(reason.length > 0, `${command.id} 必须给禁用原因`)
  }
  assert.match(byId.get('struct.assign.frame-section').disabledReason(), /先选择框架构件/)
  assert.match(byId.get('struct.assign.surface-section').disabledReason(), /先选择面构件/)
  assert.match(byId.get('struct.assign.solid-section').disabledReason(), /先选择体块构件/)
  assert.match(byId.get('struct.assign.node-axes').disabledReason(), /先选择节点/)
  assert.match(byId.get('struct.assign.link-stiffness').disabledReason(), /先选择一条连接/)
})

test('指定页：选中框架只启用框架组，其它组仍禁用', () => {
  const store = createStore({
    selection: { kind: 'member', id: 3 },
    selectionSet: { members: [3, 4], nodes: [] },
  })
  const { byId } = commandsOf(store)
  for (const id of [
    'struct.assign.frame-section',
      'struct.assign.frame-releases',
    'struct.assign.frame-orientation',
    'struct.assign.frame-segments',
    'struct.assign.frame-reverse-connection',
  ]) {
    assert.equal(byId.get(id).enabled(), true, `${id} 应启用`)
    assert.equal(byId.get(id).disabledReason(), '')
  }
  assert.equal(byId.get('struct.assign.surface-section').enabled(), false)
  assert.equal(byId.get('struct.assign.surface-reverse-axes').enabled(), false)
  assert.equal(byId.get('struct.assign.solid-section').enabled(), false)
  assert.equal(byId.get('struct.assign.node-axes').enabled(), false)
})

test('指定页：选中节点即可启用节点组（支座 / 局部系 / 弹簧都是结点属性）', () => {
  const store = createStore({
    selection: { kind: 'node', id: 1 },
    selectionSet: { members: [], nodes: [1] },
  })
  const { byId } = commandsOf(store)
  // 自由结点也能指定局部坐标系 / 加支座：不再要求"结点已有支座"。
  assert.equal(byId.get('struct.assign.node-axes').enabled(), true)
  assert.equal(byId.get('struct.assign.node-constraints').enabled(), true)
  assert.equal(byId.get('struct.assign.joint-spring').enabled(), true)

  // 没有选中节点 → 节点组命令都禁用，并给出可操作原因（与其他指定命令一致）。
  const noNode = commandsOf(createStore({ selection: null, selectionSet: { members: [], nodes: [] } }))
  assert.equal(noNode.byId.get('struct.assign.node-axes').enabled(), false)
  assert.match(noNode.byId.get('struct.assign.node-axes').disabledReason(), /先选择节点/)
})

test('指定页：直接写动作（反转）锁定 / 求解中禁用；求解中对话框命令也禁用', () => {
  for (const overrides of [{ locked: true }, { solving: true }]) {
    const store = createStore({
      selection: { kind: 'member', id: 3 },
      selectionSet: { members: [3], nodes: [] },
      ...overrides,
    })
    const reason = assignDisabledReason(store, 'frame')
    assert.ok(reason.length > 0)
    assert.match(reason, /锁定|求解|结束/)
  }
  // 设置 / 指定类对话框只拦求解中；锁定态仍可打开查看，写按钮在窗口里禁用。
  const lockedStore = createStore({
    selection: { kind: 'member', id: 3 },
    selectionSet: { members: [3], nodes: [] },
    locked: true,
  })
  assert.equal(commandsOf(lockedStore).byId.get('struct.assign.frame-section').enabled(), true)
})

test('指定页：run 打开对应的对话框（快照选择后传入）', () => {
  const store = createStore({
    selection: { kind: 'member', id: 3 },
    selectionSet: { members: [3], nodes: [] },
  })
  const { api, byId } = commandsOf(store)
  byId.get('struct.assign.frame-section').run({})
  assert.equal(api.opened.length, 1)
  assert.equal(api.opened[0].id, 'struct.assign.frame-section')

  byId.get('struct.assign.frame-orientation').run({})
  assert.equal(api.opened[1].id, 'struct.assign.member-orientation')

  // 锁定后仍打开设置窗口；保存按钮由对话框按锁禁用。
  store.state.locked = true
  byId.get('struct.assign.frame-section').run({})
  assert.equal(api.opened.length, 3, '锁定态仍应能打开设置对话框')
})

test('反转命令：按框架/索、面各自过滤选择；空选 / 锁定给出可读原因', () => {
  const empty = commandsOf(createStore({}))
  assert.equal(empty.byId.get('struct.assign.frame-reverse-connection').enabled(), false)
  assert.match(
    empty.byId.get('struct.assign.frame-reverse-connection').disabledReason(),
    /先选择框架或索构件/,
  )
  assert.equal(empty.byId.get('struct.assign.surface-reverse-axes').enabled(), false)
  assert.match(empty.byId.get('struct.assign.surface-reverse-axes').disabledReason(), /先选择面构件/)

  const surfacesOnly = commandsOf(
    createStore({ selectionSet: { members: [5], nodes: [] } }),
  )
  assert.equal(surfacesOnly.byId.get('struct.assign.surface-reverse-axes').enabled(), true)
  assert.equal(surfacesOnly.byId.get('struct.assign.frame-reverse-connection').enabled(), false)

  // 索与框架共用命令：只有索也能启用「反转连接」。
  const cableDocument = {
    ...commandDocument(),
    members: [{ id: 1, kind: 'cable', joints: [1, 2] }],
  }
  const cableOnly = commandsOf(
    createStore({ document: cableDocument, selectionSet: { members: [1], nodes: [] } }),
  )
  assert.equal(cableOnly.byId.get('struct.assign.frame-reverse-connection').enabled(), true)

  const locked = commandsOf(
    createStore({ selectionSet: { members: [1, 5], nodes: [] }, locked: true }),
  )
  for (const id of [
    'struct.assign.surface-reverse-axes',
    'struct.assign.frame-reverse-connection',
  ]) {
    assert.equal(locked.byId.get(id).enabled(), false)
    assert.match(locked.byId.get(id).disabledReason(), /锁定|解锁/)
  }
})

test('反转命令：只发送本类构件 id，成功通知并刷新；失败给服务端原因', async () => {
  const requests = []
  const fetch = async (url, init) => {
    requests.push({ url, method: init.method, body: JSON.parse(init.body) })
    return {
      ok: true,
      status: 200,
      json: async () => ({ ok: true, action: 'reverse', ids: [1, 5, 12], issues: [] }),
    }
  }
  const store = createStore({ selectionSet: { members: [1, 5, 12], nodes: [] } })
  let refreshed = 0
  store.refresh = () => {
    refreshed += 1
  }
  const { api, byId } = commandsOf(store, { fetch })

  await byId.get('struct.assign.surface-reverse-axes').run({})
  assert.equal(requests[0].url, '/api/struct/members/reverse')
  assert.equal(requests[0].method, 'POST')
  assert.deepEqual(requests[0].body, { ids: [5] }, '面命令只发送选中的面，跳过框架与连接')
  assert.match(api.messages.at(-1), /已反转 1 个面的局部轴/)

  await byId.get('struct.assign.frame-reverse-connection').run({})
  assert.deepEqual(requests[1].body, { ids: [1] }, '连接命令只发送框架与索，跳过面与连接')
  assert.match(api.messages.at(-1), /已反转 1 个框架\/索的连接方向/)
  assert.equal(refreshed, 2, '两次成功各刷新一次数据源')

  const failApi = commandsOf(
    store,
    {
      fetch: async () => ({
        ok: false,
        status: 400,
        json: async () => ({
          ok: false,
          issues: [{ code: 'member-reverse-kind-unsupported', message: '服务端拒绝反转' }],
        }),
      }),
    },
  )
  await failApi.byId.get('struct.assign.surface-reverse-axes').run({})
  assert.match(failApi.api.messages.at(-1), /反转失败：服务端拒绝反转/)
  assert.equal(refreshed, 2, '失败不触发刷新')
})

test('节点坐标：恰好一个节点才启用；多选禁用并说明"一次只能改一个"', () => {
  const single = commandsOf(
    createStore({ selection: { kind: 'node', id: 1 }, selectionSet: { members: [], nodes: [1] } }),
  )
  assert.equal(single.byId.get('struct.assign.node-coordinates').enabled(), true)
  assert.equal(single.byId.get('struct.assign.node-coordinates').disabledReason(), '')

  const multi = commandsOf(
    createStore({ selectionSet: { members: [], nodes: [1, 2] } }),
  )
  assert.equal(multi.byId.get('struct.assign.node-coordinates').enabled(), false)
  assert.match(multi.byId.get('struct.assign.node-coordinates').disabledReason(), /一次只能修改一个节点坐标/)

  const empty = commandsOf(createStore({}))
  assert.equal(empty.byId.get('struct.assign.node-coordinates').enabled(), false)
  assert.match(empty.byId.get('struct.assign.node-coordinates').disabledReason(), /先选择一个节点/)
})

test('节点坐标：run 打开对话框并传入派生结点快照（含坐标）', () => {
  const store = createStore({
    selection: { kind: 'node', id: 1 },
    selectionSet: { members: [], nodes: [1] },
  })
  const { api, byId } = commandsOf(store)
  byId.get('struct.assign.node-coordinates').run({})
  assert.equal(api.opened.length, 1)
  assert.equal(api.opened[0].id, 'struct.assign.node-coordinates')
})

test('变截面：选中框架启用（含混选面时仍只对框架生效），空选禁用', () => {
  const store = createStore({
    selection: { kind: 'member', id: 3 },
    selectionSet: { members: [3, 5], nodes: [] },
  })
  const { byId } = commandsOf(store)
  assert.equal(byId.get('struct.assign.frame-taper').enabled(), true)
  assert.equal(byId.get('struct.assign.frame-taper').disabledReason(), '')

  const empty = commandsOf(createStore({}))
  assert.equal(empty.byId.get('struct.assign.frame-taper').enabled(), false)
  assert.match(empty.byId.get('struct.assign.frame-taper').disabledReason(), /先选择框架构件/)
})

test('选择快照：正整数 id 去重保持首次出现顺序，非法值跳过，主选中补在末尾', () => {
  const document = commandDocument()
  const snapshot = assignSelectionOf({
    state: {
      document,
      selection: { kind: 'member', id: 6 },
      selectionSet: {
        members: [5, '1', 5, 0, -2, 2.5, Number.NaN, null, 7, 'x', 1],
        nodes: [8, '2', 8, 0, -1, 1.5, 3],
      },
    },
  })
  assert.deepEqual(snapshot.memberIds, [5, 1, 7, 6], '重复 id 只留首次出现；主选中 6 补在末尾')
  assert.deepEqual(snapshot.nodeIds, [8, 2, 3], '结点去重同样保持首次出现顺序')
})

test('选择快照：主选中已在集合里时不重复追加', () => {
  const document = commandDocument()
  const memberSnapshot = assignSelectionOf({
    state: {
      document,
      selection: { kind: 'member', id: 1 },
      selectionSet: { members: [1, 2], nodes: [] },
    },
  })
  assert.deepEqual(memberSnapshot.memberIds, [1, 2])
  const nodeSnapshot = assignSelectionOf({
    state: {
      document,
      selection: { kind: 'node', id: 8 },
      selectionSet: { members: [], nodes: [8, 2] },
    },
  })
  assert.deepEqual(nodeSnapshot.nodeIds, [8, 2])
})

test('选择快照：同一选择跨命令复用；选择集合或主选中变化后重建', () => {
  const document = commandDocument()
  const store = {
    state: {
      document,
      selection: null,
      selectionSet: { members: [1], nodes: [] },
    },
  }
  const first = assignSelectionOf(store)
  const again = assignSelectionOf(store)
  assert.equal(again, first, '同一选择集合（同一对象）跨命令复用同一快照')

  store.state.selectionSet = { members: [1, 2], nodes: [] }
  const grown = assignSelectionOf(store)
  assert.notEqual(grown, first, '选择集合对象替换后必须重建')
  assert.deepEqual(grown.memberIds, [1, 2])

  store.state.selection = { kind: 'member', id: 3 }
  const withPrimary = assignSelectionOf(store)
  assert.deepEqual(withPrimary.memberIds, [1, 2, 3], '主选中变化也触发重建')
})
