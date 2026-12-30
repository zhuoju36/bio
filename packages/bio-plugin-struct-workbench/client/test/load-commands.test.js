/**
 * 荷载命令的单元测试（`node --test`，替身对话框 / 数据源）。
 *
 * 钉住：
 *
 *  1. 荷载样式命令直接打开对应对话框（传 `source` 与 `onSaved`）；
 *  2. 删除荷载**没有选中就什么都不删**，有选中才按 `(patternId, loadIndex)` 删；
 *     服务端拒绝时原文显示；
 *  3. 生成组合：优先从 `source.combinationGenerators()` 列清单并用非模态对话框；
 *     宿主没有清单时退回 prompt；生成后报"已生成 N 个组合"；
 *  4. 畸形清单/选中不猜（`normalizeGenerators` / `selectedLoadOf`）；
 *  5. **定义入口唯一性**：整份工作台注册后，打开样式/工况/组合对话框的命令
 *     各只有一条、全在 `define` 页，`load` 页只剩按目标拆分的施加命令 + 编辑 + 卸载；
 *  6. 按目标拆分的施加命令（节点 / 框架 / 面 / 体块）：标题、顺序、大按钮、
 *     `initialType + lockType`、目标范围与面导荷模式、选中对象透传、锁定态零请求。
 */
import assert from 'node:assert/strict'
import test from 'node:test'

import {
  createLoadCommands,
  normalizeGenerators,
  readCombinationGenerators,
  selectedLoadOf,
} from '../load-commands.js'
import { APPLY_LOAD_ENTRIES, createApplyLoadCommands, workbenchClient } from '../index.js'
import { translate } from '../i18n.js'
import { click, collectElements, createStubDocument } from './dom-stub.js'
import { sampleDocument } from './fixtures.js'

/* ────────────────────────────── 夹具 ────────────────────────────── */

function createApi({ openDialog } = {}) {
  const notifications = []
  const statuses = []
  return {
    notifications,
    statuses,
    api: {
      // P155：删除确认走宿主消息对话框（api.ui.confirm），默认同意。
      ui: { confirm: async () => true, prompt: async () => null },
      notify(message, kind = 'info') {
        notifications.push({ message, kind })
      },
      setStatus(text) {
        statuses.push(text)
      },
      ...(openDialog === undefined ? {} : { openDialog }),
    },
  }
}

function createStore({ document = sampleDocument(), selection = null, selectionSet } = {}) {
  let refreshes = 0
  // 与真实 store 同构：`selectionSet` 由视口多选广播写入（members / nodes），
  // 单选 `selection` 只决定"主选中"。命令的 enabled 读前者。
  const derivedSet =
    selectionSet ??
    (selection === null
      ? { members: [], nodes: [] }
      : selection.kind === 'member'
        ? { members: [selection.id], nodes: [] }
        : selection.kind === 'node'
          ? { members: [], nodes: [selection.id] }
          : { members: [], nodes: [] })
  return {
    state: { document, selection, selectionSet: derivedSet },
    get refreshes() {
      return refreshes
    },
    refresh() {
      refreshes += 1
    },
  }
}

/** 有面 / 有体块的文档：让面荷载与实体面压力命令也有可施加目标。 */
function documentFor(type) {
  const base = sampleDocument()
  if (type === 'surface') {
    return {
      ...base,
      members: [
        ...base.members,
        {
          id: 9,
          kind: 'surface',
          name: 'S1',
          sectionId: 10,
          materialId: 20,
          points: [
            [0, 0, 0],
            [6, 0, 4],
          ],
          corners: [
            [0, 0, 0],
            [6, 0, 0],
            [6, 0, 4],
            [0, 0, 4],
          ],
        },
      ],
    }
  }
  if (type === 'face-pressure') {
    return {
      ...base,
      members: [
        ...base.members,
        {
          id: 10,
          kind: 'solid',
          name: 'T1',
          sectionId: 10,
          materialId: 20,
          vertices: [
            [0, 0, 0],
            [1, 0, 0],
            [1, 1, 0],
            [0, 1, 0],
          ],
        },
      ],
    }
  }
  return base
}

function createDialogs() {
  const calls = []
  return {
    calls,
    dialogs: {
      openPatternDialog(api, options) {
        calls.push({ name: 'pattern', options })
        return { hold: true }
      },
      openLoadPickerDialog(api, options) {
        calls.push({ name: 'picker', options })
        return { hold: true }
      },
    },
  }
}

function sourceWith(overrides = {}) {
  const calls = []
  return { calls, source: { ...overrides } }
}

/* ────────────────────────────── 纯函数 ────────────────────────────── */

test('normalizeGenerators：接受数组 / {generators} / {list} / 字符串项，坏条目丢弃', () => {
  assert.deepEqual(normalizeGenerators([{ id: 'a', label: 'A' }, 'b']), [
    { id: 'a', label: 'A' },
    { id: 'b', label: 'b' },
  ])
  assert.deepEqual(normalizeGenerators({ generators: [{ id: 'x' }] }), [
    { id: 'x', label: 'x' },
  ])
  assert.deepEqual(normalizeGenerators({ list: ['y'] }), [{ id: 'y', label: 'y' }])
  // 有空条目就不算"空清单"；全坏才是 undefined。
  assert.deepEqual(normalizeGenerators([null, { id: '' }, 3]), undefined)
  assert.equal(normalizeGenerators(undefined), undefined)
  assert.equal(normalizeGenerators({}), undefined)
})

test('readCombinationGenerators：读第一个可用清单方法；抛错返回 undefined', async () => {
  const empty = await readCombinationGenerators({})
  assert.equal(empty, undefined)

  const fromRegistry = await readCombinationGenerators({
    combinationGenerators() {
      return [{ id: 'gb50068-auto', label: 'GB 50068 自动组合' }]
    },
  })
  assert.deepEqual(fromRegistry, [{ id: 'gb50068-auto', label: 'GB 50068 自动组合' }])

  const thrown = await readCombinationGenerators({
    combinationGenerators() {
      throw new Error('注册表不可用')
    },
  })
  assert.equal(thrown, undefined)
})

test('selectedLoadOf：优先读专门的 loadSelection，回退兼容通用 selection', () => {
  assert.deepEqual(
    selectedLoadOf({ state: { selection: { kind: 'load', patternId: 40, loadIndex: 1 } } }),
    { patternId: 40, loadIndex: 1 },
  )
  // 右栏/表格点击写入的 loadSelection：构件选中保持不变（属性仍看那个构件）。
  assert.deepEqual(
    selectedLoadOf({
      state: {
        loadSelection: { kind: 'load', patternId: 41, loadIndex: 0 },
        selection: { kind: 'member', id: 3 },
      },
    }),
    { patternId: 41, loadIndex: 0 },
  )
  // 表格把 patternId 写进 id 的既有约定。
  assert.deepEqual(
    selectedLoadOf({ state: { selection: { kind: 'load', id: 41, loadIndex: 0 } } }),
    { patternId: 41, loadIndex: 0 },
  )
  // 坏的 loadSelection 不阻止回退到合法 selection。
  assert.deepEqual(
    selectedLoadOf({
      state: {
        loadSelection: { kind: 'load', patternId: 41, loadIndex: -1 },
        selection: { kind: 'load', patternId: 40, loadIndex: 2 },
      },
    }),
    { patternId: 40, loadIndex: 2 },
  )
  assert.equal(
    selectedLoadOf({ state: { selection: { kind: 'load', patternId: 40, loadIndex: 1.5 } } }),
    undefined,
  )
  assert.equal(selectedLoadOf({ state: { selection: { kind: 'member', id: 1 } } }), undefined)
  assert.equal(selectedLoadOf({ state: { selection: null } }), undefined)
})

/* ────────────────────────────── 注册与对话框 ────────────────────────────── */

test('命令注册：3 条（定义组样式/生成组合 + 卸载组删除）的 id / tab / group / order（编辑荷载按钮与组已移除）', () => {
  const { api } = createApi()
  const { commands } = createLoadCommands({ api, source: {}, store: createStore() })
  const byId = new Map(commands.map((command) => [command.id, command]))
  assert.equal(byId.size, 3)
  const expected = [
    ['struct.load.style', 'load', 'load-definition', 'workbench.group.load-definition', 10],
    ['struct.load.generate-combinations', 'load', 'load-definition', 'workbench.group.load-definition', 13],
    ['struct.load.remove', 'load', 'unload', 'workbench.group.unload', 50],
  ]
  for (const [id, tab, group, labelKey, order] of expected) {
    const command = byId.get(id)
    assert.ok(command !== undefined, `缺少命令 ${id}`)
    assert.equal(command.tab, tab)
    assert.equal(command.group, group)
    assert.equal(command.groupLabel(), translate('zh-CN', labelKey))
    assert.equal(command.order, order)
    assert.equal(typeof command.run, 'function')
  }
  // 生成组合保持 small（与工况/组合的大按钮同组但不抢视觉重量）。
  assert.equal(byId.get('struct.load.generate-combinations').size, 'small')
  // 「编辑荷载」按钮及独占的「编辑」组不得再出现在荷载页命令里。
  assert.equal(byId.has('struct.load.edit'), false)
  assert.equal(commands.some((command) => command.group === 'load-edit'), false)
  // 荷载页不再有"打开定义对话框"的重复入口（唯一入口在 `struct.define.*`）。
  assert.equal(byId.has('struct.load.case'), false)
  assert.equal(byId.has('struct.load.combination'), false)
})

test('荷载样式：直接打开对应对话框并带上数据源与 onSaved', () => {
  const { api } = createApi()
  const { calls, dialogs } = createDialogs()
  const store = createStore()
  const source = {}
  const { commands } = createLoadCommands({ api, source, store, dialogs })
  const byId = new Map(commands.map((command) => [command.id, command]))

  byId.get('struct.load.style').run()

  assert.deepEqual(
    calls.map((call) => call.name),
    ['pattern'],
  )
  for (const call of calls) {
    assert.equal(call.options.source, source)
    assert.equal(typeof call.options.onSaved, 'function')
  }
  // onSaved 应该刷新面板（写操作后由对话框回调）。
  calls[0].options.onSaved()
  assert.equal(store.refreshes, 1)
})

test('样式对话框抛错时提示"窗口打不开"，不静默', () => {
  const { api, notifications } = createApi()
  const { commands } = createLoadCommands({
    api,
    source: {},
    store: createStore(),
    dialogs: {
      openPatternDialog() {
        throw new Error('宿主没有 openDialog')
      },
    },
  })
  commands.find((command) => command.id === 'struct.load.style').run()
  assert.match(notifications[0].message, /荷载编辑窗口打不开/)
  assert.match(notifications[0].message, /宿主没有 openDialog/)
})

/* ───────────────────── 定义入口唯一性（整份工作台） ───────────────────── */

/**
 * 整份工作台的注册替身。
 *
 * 同一 id 注册两次直接抛错（钉住"不重复 id"）；`registerRibbonCommands`
 * 会把抛错收进通知，所以调用方还要断言通知为空——否则重复 id 会被
 * "一条失败不拖垮其余"的兜底悄悄吞掉。
 */
function createWholeRibbonApi() {
  const commands = new Map()
  const notifications = []
  return {
    commands,
    notifications,
    api: {
      registerPanel: () => () => {},
      // apply 会发布 bio.selection.v1；装配期不应因缺 services 告警。
      services: {
        provide: () => () => {},
        get: () => undefined,
        subscribe: () => () => {},
        ids: () => [],
      },
      registerRibbonCommand(command) {
        if (commands.has(command.id)) {
          throw new Error(`功能区命令 id ${command.id} 重复注册`)
        }
        commands.set(command.id, command)
        return () => commands.delete(command.id)
      },
      notify(message, kind) {
        notifications.push({ message, kind })
      },
      setStatus() {},
      structWorkbench: { document: () => sampleDocument() },
    },
  }
}

test('荷载定义入口唯一性：样式/工况/组合各一条，且都在 load 页', () => {
  const { api, commands, notifications } = createWholeRibbonApi()
  const dispose = workbenchClient.apply(api)
  try {
    assert.deepEqual(notifications, [], '装配期间不应有注册失败/连接失败提示')

    const all = [...commands.values()]
    // 打开定义对话框的三类命令：按 id 判定「恰好一条 + 在 load 页 + 分组正确」。
    const dialogEntries = [
      { label: '荷载样式', id: 'struct.load.style', group: 'load-definition', order: 10 },
      { label: '荷载工况', id: 'struct.define.case', group: 'load-definition', order: 11 },
      { label: '荷载组合', id: 'struct.define.combination', group: 'load-definition', order: 12 },
    ]
    for (const entry of dialogEntries) {
      const hits = all.filter((command) => command.id === entry.id)
      assert.equal(hits.length, 1, `${entry.label}对话框应恰好一个入口`)
      assert.equal(hits[0].tab, 'load', `${entry.label}入口应在荷载页`)
      assert.equal(hits[0].group, entry.group)
      assert.equal(hits[0].order, entry.order)
      // groupLabel 必须是函数（切语言时现算），不能是注册时冻结的字符串。
      assert.equal(typeof hits[0].groupLabel, 'function')
      assert.equal(hits[0].groupLabel(), translate('zh-CN', 'workbench.group.' + entry.group))
    }

    // 被删除的重复 id 不得复活：工况/组合的唯一入口是 struct.define.*。
    assert.equal(commands.has('struct.load.case'), false)
    assert.equal(commands.has('struct.load.combination'), false)

    // 荷载页：十二条施加命令 + 独立卸载组 + 荷载样式/工况/组合定义入口 + 函数与质量源整组。
    const loadCommands = all.filter((command) => command.tab === 'load')
    assert.deepEqual(
      loadCommands.map((command) => command.id).sort(),
      [
        'struct.define.case',
        'struct.define.combination',
        'struct.define.mass-source',
        'struct.define.response-spectrum',
        'struct.define.time-function',
        'struct.load.apply.displacement',
        'struct.load.apply.face-pressure',
        'struct.load.apply.frame',
        'struct.load.apply.nodal',
        'struct.load.apply.solid.temperature',
        'struct.load.apply.span-point',
        'struct.load.apply.strain',
        'struct.load.apply.surface',
        'struct.load.apply.surface-transfer',
        'struct.load.apply.surface.strain',
        'struct.load.apply.surface.temperature',
        'struct.load.apply.temperature',
        'struct.load.generate-combinations',
        'struct.load.remove',
        'struct.load.style',
      ],
    )
    for (const command of loadCommands) {
      assert.ok(
        ['load-definition', 'functions-mass', 'nodal', 'frame', 'surface', 'solid', 'unload'].includes(command.group),
        `荷载页分组只能是定义 / 函数与质量源 / 节点 / 框架 / 面 / 体块 / 卸载，实际「${command.group}」（${command.id}）`,
      )
      assert.equal(command.groupLabel(), translate('zh-CN', 'workbench.group.' + command.group))
      assert.ok(
        !['load-style', 'cases-combos', 'apply'].includes(command.group),
        `荷载页不应有旧组「${command.group}」（${command.id}）`,
      )
    }
    // 「编辑荷载」按钮与独占的「编辑」组已移除；「函数与质量源」整组从 define（界面名「编辑」）移到 load。
    assert.equal(commands.has('struct.load.edit'), false)
    assert.equal(loadCommands.some((command) => command.group === 'load-edit'), false)
    assert.equal(all.some((command) => command.tab === 'define' && command.group === 'functions-mass'), false)
    const massGroup = loadCommands
      .filter((command) => command.group === 'functions-mass')
      .sort((left, right) => left.order - right.order)
    assert.deepEqual(
      massGroup.map((command) => [command.id, command.order]),
      [
        ['struct.define.mass-source', 15],
        ['struct.define.response-spectrum', 16],
        ['struct.define.time-function', 17],
      ],
    )
    for (const command of massGroup) {
      assert.equal(command.groupLabel(), translate('zh-CN', 'workbench.group.functions-mass'))
      assert.equal(command.groupLabel(), '函数与质量源')
    }
    // 组秩按最小 order 计：定义(10) < 函数与质量源(15) < 节点施加(20)。
    const minOrderOf = (group) => Math.min(...loadCommands.filter((c) => c.group === group).map((c) => c.order))
    assert.ok(minOrderOf('load-definition') < minOrderOf('functions-mass'))
    assert.ok(minOrderOf('functions-mass') < minOrderOf('nodal'))
    // 四个施加组按 节点 → 框架 → 面 → 体块 排列；每组内按 order 排。
    const groupOrder = ['nodal', 'frame', 'surface', 'solid', 'unload']
    const ordered = loadCommands
      .filter((command) => groupOrder.includes(command.group))
      .sort((left, right) => groupOrder.indexOf(left.group) - groupOrder.indexOf(right.group))
    assert.deepEqual(
      ordered.map((command) => command.id),
      [
        'struct.load.apply.nodal',
        'struct.load.apply.displacement',
        'struct.load.apply.frame',
        'struct.load.apply.temperature',
        'struct.load.apply.strain',
        'struct.load.apply.span-point',
        'struct.load.apply.surface',
        'struct.load.apply.surface-transfer',
        'struct.load.apply.surface.temperature',
        'struct.load.apply.surface.strain',
        'struct.load.apply.face-pressure',
        'struct.load.apply.solid.temperature',
        'struct.load.remove',
      ],
    )
    // 框架组：框架荷载大按钮 + 框架温度 / 框架应变 / 跨内集中力为独立小按钮。
    assert.equal(commands.get('struct.load.apply.frame')?.size, 'large')
    assert.equal(commands.get('struct.load.apply.temperature')?.size, 'small')
    assert.equal(commands.get('struct.load.apply.strain')?.size, 'small')
    assert.equal(commands.get('struct.load.apply.span-point')?.size, 'small')
    assert.deepEqual(
      [
        'struct.load.apply.nodal',
        'struct.load.apply.displacement',
        'struct.load.apply.frame',
        'struct.load.apply.temperature',
        'struct.load.apply.strain',
        'struct.load.apply.span-point',
        'struct.load.apply.surface',
        'struct.load.apply.surface-transfer',
        'struct.load.apply.surface.temperature',
        'struct.load.apply.surface.strain',
        'struct.load.apply.face-pressure',
        'struct.load.apply.solid.temperature',
      ].map((id) => commands.get(id)?.title()),
      [
        '节点荷载',
        '强制节点位移',
        '框架荷载',
        '框架温度荷载',
        '框架应变荷载',
        '跨内集中力',
        '面荷载',
        '面导荷载',
        '面温度荷载',
        '面应变荷载',
        '实体面压力',
        '体块温度',
      ],
    )
    for (const command of loadCommands.filter((candidate) => candidate.group !== 'unload')) {
      assert.equal(command.title().length > 0, true)
    }
    // 删除荷载在独立「卸载」组：语义上不属于任何施加组。
    assert.equal(commands.get('struct.load.remove')?.group, 'unload')
    assert.equal(commands.get('struct.load.remove')?.order, 50)
    // 旧的单一入口已删除：不能留下"重复/失效按钮"。
    assert.equal(commands.has('struct.load.apply'), false)

    // 荷载页「定义」组：样式 10 → 工况 11 → 组合 12 → 生成组合 13（small），
    // 组秩按最小 order 10 计，排在整个荷载页最前。
    const generate = commands.get('struct.load.generate-combinations')
    assert.ok(generate !== undefined)
    assert.equal(generate.tab, 'load')
    assert.equal(generate.group, 'load-definition')
    assert.equal(generate.order, 13)
    assert.equal(generate.size, 'small')
    assert.equal(commands.get('struct.load.style')?.group, 'load-definition')
    assert.equal(commands.get('struct.define.case')?.group, 'load-definition')
    assert.equal(commands.get('struct.define.combination')?.group, 'load-definition')
  } finally {
    dispose()
  }
})

test('编辑荷载：打开选择器并把选中的条目写进 store.loadSelection', () => {
  const { api } = createApi()
  const { calls, dialogs } = createDialogs()
  const base = createStore()
  let selected
  const store = {
    ...base,
    selectLoad(selection) {
      selected = selection
    },
  }
  const source = { document: () => sampleDocument() }
  const controller = createLoadCommands({ api, source, store, dialogs })
  // Ribbon 上的「编辑荷载」按钮已移除，底层选择器函数仍保留在控制器上，直接测其逻辑。
  assert.equal(controller.commands.some((candidate) => candidate.id === 'struct.load.edit'), false)
  controller.editExisting()
  assert.equal(calls[0]?.name, 'picker')
  assert.equal(calls[0].options.source, source)
  assert.equal(typeof calls[0].options.onChanged, 'function')
  calls[0].options.onSelect({
    patternId: 40,
    loadIndex: 1,
    load: { kind: 'temperature', member: 3, ignored: true },
  })
  assert.deepEqual(selected, { kind: 'load', patternId: 40, loadIndex: 1 })
})

/* ────────────────────────────── 删除荷载 ────────────────────────────── */

test('删除荷载：没有选中时什么都不删，并提示去哪选', async () => {
  const { api, notifications } = createApi()
  const { calls, source } = sourceWith({
    saveLoad(payload) {
      calls.push(payload)
      return { ok: true }
    },
  })
  const controller = createLoadCommands({ api, source, store: createStore() })
  assert.equal(await controller.removeSelected(), false)
  assert.deepEqual(calls, [])
  assert.match(notifications[0].message, /先通过「编辑荷载…」选中一条荷载/)
})

test('删除荷载：有选中时按 patternId + loadIndex 删除并刷新', async () => {
  const { api, statuses } = createApi()
  const { calls, source } = sourceWith({
    saveLoad(payload) {
      calls.push(payload)
      return { ok: true }
    },
    reload() {
      calls.push({ reload: true })
    },
  })
  const store = createStore({
    selection: { kind: 'load', patternId: 40, loadIndex: 1 },
  })
  const controller = createLoadCommands({ api, source, store })
  assert.equal(await controller.removeSelected(), true)
  // 打开生成器清单不会被调用；这里只关心删除请求。
  assert.deepEqual(calls[0], { action: 'remove', patternId: 40, loadIndex: 1 })
  assert.equal(calls[1].reload, true)
  assert.equal(store.refreshes, 1)
  assert.match(statuses.at(-1), /荷载已删除/)
})

test('删除荷载：服务端拒绝时原文显示（不改写）', async () => {
  const { api, notifications } = createApi()
  const { source } = sourceWith({
    saveLoad() {
      return { ok: false, error: { message: '样式 #40 不存在' } }
    },
  })
  const store = createStore({
    selection: { kind: 'load', patternId: 40, loadIndex: 0 },
  })
  const controller = createLoadCommands({ api, source, store })
  assert.equal(await controller.removeSelected(), false)
  assert.deepEqual(notifications, [{ message: '样式 #40 不存在', kind: 'error' }])
})

/* ────────────────────────────── 生成组合 ────────────────────────────── */

test('生成组合：宿主没有 generateCombinations 时明说缺什么', async () => {
  const { api, notifications } = createApi()
  const controller = createLoadCommands({ api, source: {}, store: createStore() })
  assert.equal(await controller.generate('gb50068-auto'), false)
  assert.match(notifications[0].message, /source\.generateCombinations/)
})

test('生成组合：没有生成器清单时退回 prompt，生成后报"已生成 N 个组合"', async () => {
  const { api, statuses } = createApi()
  const asked = []
  const generated = []
  const { source } = sourceWith({
    generateCombinations(generatorId) {
      generated.push(generatorId)
      return { added: [1, 2], skipped: [{}, {}], notes: ['按 GB 50068'] }
    },
    reload() {},
  })
  const controller = createLoadCommands({
    api,
    source,
    store: createStore(),
    prompt(message, initial) {
      asked.push({ message, initial })
      return ' gb50068-auto '
    },
  })
  assert.equal(await controller.generate(), true)
  assert.deepEqual(generated, ['gb50068-auto'], 'prompt 输入的空白要 trim')
  assert.equal(asked[0].initial, 'gb50068-auto')
  assert.match(statuses.at(-1), /已生成 2 个组合，跳过 2 个/)
})

test('生成组合：取消 prompt 时不发请求', async () => {
  const { api } = createApi()
  let calls = 0
  const controller = createLoadCommands({
    api,
    source: {
      generateCombinations() {
        calls += 1
        return { added: [] }
      },
    },
    store: createStore(),
    prompt: () => null,
  })
  assert.equal(await controller.generate(), false)
  assert.equal(calls, 0)
})

test('生成组合：有生成器清单时用非模态对话框下拉，确认后调用对应 id', async () => {
  const doc = createStubDocument()
  const dialogs = []
  const openDialog = (options) => {
    // 与平台 DialogHandle 同形：root 包含 body 与 footer（P155 动作在 footer）。
    const root = doc.createElement('div')
    const body = doc.createElement('div')
    const footer = doc.createElement('div')
    root.append(body, footer)
    const handle = {
      options,
      body,
      root,
      footer,
      close() {
        handle.closed = true
      },
    }
    dialogs.push(handle)
    return handle
  }
  const { api } = createApi({ openDialog })
  const generated = []
  const source = {
    combinationGenerators() {
      return [
        { id: 'gb50068-auto', label: 'GB 50068 自动组合' },
        { id: 'custom', label: '自定义组合' },
      ]
    },
    generateCombinations(generatorId) {
      generated.push(generatorId)
      return { added: [1], skipped: [] }
    },
    reload() {},
  }
  const controller = createLoadCommands({ api, source, store: createStore() })
  const pending = controller.generate()
  // 先 await 一次：`generate()` 先读生成器清单（async），对话框在微任务后才建。
  await new Promise((resolve) => setImmediate(resolve))
  assert.equal(dialogs.length, 1)
  assert.equal(dialogs[0].options.modal, false)
  const selects = collectElements(
    dialogs[0].body,
    (element) => element.tagName === 'SELECT',
  )
  assert.equal(selects.length, 1)
  selects[0].value = 'custom'
  // P155：动作按钮进 footer（与其它对话框一致），所以按整窗检索。
  const confirm = collectElements(
    dialogs[0].root,
    (element) => element.className.includes('bio-generate-combinations-confirm'),
  )[0]
  assert.ok(confirm !== undefined)
  click(confirm)
  assert.equal(await pending, true)
  assert.deepEqual(generated, ['custom'])
  assert.equal(dialogs[0].closed, true)
})

test('生成组合：服务端拒绝时原文显示', async () => {
  const { api, notifications } = createApi()
  const controller = createLoadCommands({
    api,
    source: {
      generateCombinations() {
        return { ok: false, error: { message: '文档里没有恒载工况，无法判定分项系数' } }
      },
    },
    store: createStore(),
    prompt: () => 'gb50068-auto',
  })
  assert.equal(await controller.generate(), false)
  assert.deepEqual(notifications, [
    { message: '文档里没有恒载工况，无法判定分项系数', kind: 'error' },
  ])
})

test('生成组合：抛错时原样显示异常消息', async () => {
  const { api, notifications } = createApi()
  const controller = createLoadCommands({
    api,
    source: {
      generateCombinations() {
        throw new Error('注册表里没有生成器 gb50068-auto')
      },
    },
    store: createStore(),
    prompt: () => 'gb50068-auto',
  })
  assert.equal(await controller.generate(), false)
  assert.deepEqual(notifications, [
    { message: '注册表里没有生成器 gb50068-auto', kind: 'error' },
  ])
})

/* ───────── 十二条按目标拆分的施加命令（节点 / 框架 / 面 / 体块） ───────── */

function applySource() {
  return {
    document: () => sampleDocument(),
    saveLoad() {
      return { ok: true }
    },
    applyLoad() {
      return { ok: true }
    },
    applySpanPointLoad() {
      return { ok: true }
    },
    savePattern() {
      return { ok: true }
    },
  }
}

test('十二条施加命令：标题/分组/大小/类型锁定/目标范围/选择快照透传', () => {
  const { api } = createApi()
  const store = createStore({ selectionSet: { members: [3], nodes: [2] } })
  const source = applySource()
  const opened = []
  const commands = createApplyLoadCommands({
    api,
    source,
    store,
    openLoad(_api, options) {
      opened.push(options)
    },
  })

  assert.equal(commands.length, 12)
  assert.deepEqual(
    APPLY_LOAD_ENTRIES.map((entry) => entry.type),
    [
      'nodal',
      'displacement',
      'line',
      'temperature',
      'strain',
      'span-point',
      'surface',
      'surface',
      'temperature',
      'strain',
      'face-pressure',
      'temperature',
    ],
  )
  assert.deepEqual(
    APPLY_LOAD_ENTRIES.map((entry) => entry.group),
    [
      'nodal',
      'nodal',
      'frame',
      'frame',
      'frame',
      'frame',
      'surface',
      'surface',
      'surface',
      'surface',
      'solid',
      'solid',
    ],
  )
  assert.deepEqual(
    commands.map((command) => command.title()),
    [
      '节点荷载',
      '强制节点位移',
      '框架荷载',
      '框架温度荷载',
      '框架应变荷载',
      '跨内集中力',
      '面荷载',
      '面导荷载',
      '面温度荷载',
      '面应变荷载',
      '实体面压力',
      '体块温度',
    ],
  )
  assert.deepEqual(
    commands.map((command) => command.order),
    [20, 25, 30, 31, 32, 33, 40, 41, 42, 43, 50, 51],
  )
  assert.deepEqual(commands.map((command) => command.size), [
    'large',
    'large',
    'large',
    'small',
    'small',
    'small',
    'large',
    'small',
    'small',
    'small',
    'small',
    'small',
  ])
  assert.equal(new Set(commands.map((command) => command.icon)).size, 12, '十二个图标应能区分')
  for (const command of commands) {
    assert.equal(command.tab, 'load')
    command.run()
  }

  assert.equal(opened.length, 12)
  assert.deepEqual(
    opened.map((options) => options.initialType),
    [
      'nodal',
      'displacement',
      'line',
      'temperature',
      'strain',
      'span-point',
      'surface',
      'surface',
      'temperature',
      'strain',
      'face-pressure',
      'temperature',
    ],
  )
  for (const options of opened) {
    assert.equal(options.lockType, true, '每个入口都必须锁定类型')
    assert.deepEqual(
      options.selectionSet,
      { members: [3], nodes: [2] },
      '选择快照原样交给对话框（P6.5：目标来自当前选择）',
    )
    assert.equal(options.source, source)
  }
  // 同一 kind 的不同入口必须带各自的目标范围；面导荷载再带导荷模式。
  assert.deepEqual(
    opened.map((options) => options.targetScope),
    [
      undefined,
      undefined,
      'frame',
      'frame',
      'frame',
      'frame',
      'surface',
      'surface',
      'surface',
      'surface',
      'solid',
      'solid',
    ],
  )
  assert.deepEqual(
    opened.map((options) => options.surfaceTransferMode),
    [
      undefined,
      undefined,
      undefined,
      undefined,
      undefined,
      undefined,
      'shell',
      'frames-or-joints',
      undefined,
      undefined,
      undefined,
      undefined,
    ],
  )
  assert.deepEqual(
    opened.map((options) => options.dialogTitle),
    commands.map((command) => command.title()),
  )
  assert.deepEqual(
    opened.map((options) => options.dialogId),
    [
      undefined,
      undefined,
      undefined,
      undefined,
      undefined,
      undefined,
      undefined,
      'struct-workbench.loads.apply.surface-transfer',
      'struct-workbench.loads.apply.surface-temperature',
      'struct-workbench.loads.apply.surface-strain',
      undefined,
      'struct-workbench.loads.apply.solid-temperature',
    ],
  )
  opened[0].onChanged()
  assert.equal(store.refreshes, 1)
})

test('命令的 enabled 由当前选择决定：无选择 / 不兼容 → 禁用并说明原因', () => {
  const { api } = createApi()
  const empty = createApplyLoadCommands({
    api,
    source: applySource(),
    store: createStore(),
    openLoad() {},
  })
  const line = empty.find((command) => command.id === 'struct.load.apply.frame')
  assert.equal(line.enabled(), false, '空选择时禁用')
  assert.match(line.disabledReason(), /没有可施加框架荷载的选中对象|没有选中/)

  const surface = createApplyLoadCommands({
    api,
    source: { ...applySource(), document: () => documentFor('surface') },
    store: createStore({ document: documentFor('surface'), selectionSet: { members: [9], nodes: [] } }),
    openLoad() {},
  })
  assert.equal(
    surface.find((command) => command.id === 'struct.load.apply.surface').enabled(),
    true,
    '选中面时面荷载可用',
  )
  assert.equal(
    surface.find((command) => command.id === 'struct.load.apply.frame').enabled(),
    false,
    '选中面时框架荷载禁用',
  )
  // 目标范围拆分后：框架温度 / 框架应变对选中面禁用；面温度 / 面应变 /
  // 面导荷载对选中面启用。
  assert.equal(
    surface.find((command) => command.id === 'struct.load.apply.temperature').enabled(),
    false,
    '选中面时框架温度荷载禁用',
  )
  assert.equal(
    surface.find((command) => command.id === 'struct.load.apply.strain').enabled(),
    false,
    '选中面时框架应变荷载禁用',
  )
  assert.equal(
    surface.find((command) => command.id === 'struct.load.apply.surface.temperature').enabled(),
    true,
    '选中壳 / 板 / 膜面时面温度荷载可用',
  )
  assert.equal(
    surface.find((command) => command.id === 'struct.load.apply.surface.strain').enabled(),
    true,
    '选中壳 / 膜面时面应变荷载可用',
  )
  assert.equal(
    surface.find((command) => command.id === 'struct.load.apply.surface-transfer').enabled(),
    true,
    '选中面时面导荷载可用',
  )

  // 选中框架：框架温度 / 框架应变可用；面入口与体块温度不可用。
  const frameDocument = sampleDocument()
  const frame = createApplyLoadCommands({
    api,
    source: { ...applySource(), document: () => frameDocument },
    store: createStore({ document: frameDocument, selectionSet: { members: [1], nodes: [] } }),
    openLoad() {},
  })
  assert.equal(
    frame.find((command) => command.id === 'struct.load.apply.temperature').enabled(),
    true,
    '选中框架时框架温度荷载可用',
  )
  assert.equal(
    frame.find((command) => command.id === 'struct.load.apply.strain').enabled(),
    true,
    '选中框架时框架应变荷载可用',
  )
  assert.equal(
    frame.find((command) => command.id === 'struct.load.apply.surface.temperature').enabled(),
    false,
    '选中框架时面温度荷载禁用',
  )
  assert.equal(
    frame.find((command) => command.id === 'struct.load.apply.surface.strain').enabled(),
    false,
    '选中框架时面应变荷载禁用',
  )
  assert.equal(
    frame.find((command) => command.id === 'struct.load.apply.surface-transfer').enabled(),
    false,
    '选中框架时面导荷载禁用',
  )
  assert.equal(
    frame.find((command) => command.id === 'struct.load.apply.solid.temperature').enabled(),
    false,
    '选中框架时体块温度禁用',
  )

  // 选中体块：体块温度与实体面压力可用，框架 / 面温度不可用。
  const solidDocument = documentFor('face-pressure')
  const solid = createApplyLoadCommands({
    api,
    source: { ...applySource(), document: () => solidDocument },
    store: createStore({ document: solidDocument, selectionSet: { members: [10], nodes: [] } }),
    openLoad() {},
  })
  assert.equal(
    solid.find((command) => command.id === 'struct.load.apply.solid.temperature').enabled(),
    true,
    '选中体块时体块温度可用',
  )
  assert.equal(
    solid.find((command) => command.id === 'struct.load.apply.face-pressure').enabled(),
    true,
    '选中体块时实体面压力可用',
  )
  assert.equal(
    solid.find((command) => command.id === 'struct.load.apply.temperature').enabled(),
    false,
    '选中体块时框架温度禁用',
  )
  assert.equal(
    solid.find((command) => command.id === 'struct.load.apply.surface.temperature').enabled(),
    false,
    '选中体块时面温度禁用',
  )
})

test('只导荷面：面荷载置灰并指向面导荷载，面导荷载仍可用', () => {
  const { api } = createApi()
  const base = documentFor('surface')
  const document_ = {
    ...base,
    members: base.members.map((member) =>
      member.id === 9 ? { ...member, surface: { ...member.surface, behavior: 'none' } } : member,
    ),
  }
  const commands = createApplyLoadCommands({
    api,
    source: { ...applySource(), document: () => document_ },
    store: createStore({ document: document_, selectionSet: { members: [9], nodes: [] } }),
    openLoad() {},
  })
  const byId = new Map(commands.map((command) => [command.id, command]))
  const surface = byId.get('struct.load.apply.surface')
  assert.equal(surface.enabled(), false, '只导荷面没有壳单元，面荷载禁用')
  assert.match(surface.disabledReason(), /面导荷载|只导荷面/)
  assert.equal(byId.get('struct.load.apply.surface-transfer').enabled(), true)
  assert.equal(
    byId.get('struct.load.apply.surface.temperature').enabled(),
    false,
    '只导荷面不派生单元，面温度也禁用',
  )
})

test('锁定态：十二条施加命令都零请求、不打开对话框、给可读提示', () => {
  const { api, notifications } = createApi()
  const store = createStore({ selectionSet: { members: [1], nodes: [] } })
  store.state.locked = true
  let opens = 0
  const commands = createApplyLoadCommands({
    api,
    source: applySource(),
    store,
    openLoad() {
      opens += 1
    },
  })
  for (const command of commands) command.run()
  assert.equal(opens, 0, '模型锁定时一条对话框都不开')
  assert.equal(notifications.length, 12)
  for (const notification of notifications) {
    assert.equal(notification.kind, 'info')
    assert.match(notification.message, /模型已锁定/)
    assert.match(notification.message, /解锁/)
  }
})

test('缺荷载接口：十二条命令都禁用并说明缺什么', () => {
  const { api } = createApi()
  const commands = createApplyLoadCommands({
    api,
    source: { document: () => sampleDocument() },
    store: createStore(),
    openLoad() {
      throw new Error('不应打开')
    },
  })
  for (const command of commands) {
    assert.equal(command.enabled(), false)
    assert.match(command.disabledReason(), /缺 \/api\/struct\/loads/)
  }
})
