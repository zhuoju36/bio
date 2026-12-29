/**
 * 结果类页签的禁用驱动（需求 9）契约测试。
 *
 * 三种状态 → 结果页签与共享「构件设计」页签：
 *  - 没有文档 / 未求解 / 结果 hash 与当前模型不符（快照 `stale`）→ 结果页禁用；
 *  - 有文档 + 有结果且不过期 → 恢复（切到符合时自动恢复）；
 *  - 「构件设计」页签只要求有文档，不要求已有结果；忽略荷载 warning 不禁用它。
 *
 * 判据复用 `result-presence.js` 的 `viewHasResults`（`stale` + 结果内容），
 * 不在这里重算 inputHash。
 */
import assert from 'node:assert/strict'
import { test } from 'node:test'

import {
  MEMBER_DESIGN_TAB_ID,
  RESULT_TAB_ID,
  RESULT_TAB_IDS,
  applyResultTabAvailability,
  createResultTabGate,
  resultTabsAvailability,
} from '../result-tabs.js'

/** 有结果的快照：一条工况结果，未过期。 */
function solvedState(overrides = {}) {
  return {
    document: { name: '模型' },
    stale: false,
    run: { inputHash: 'hash-1', result: { cases: { 恒载: { displacements: [] } } } },
    ...overrides,
  }
}

/** 只记录 setTabEnabled 调用的 ribbon 替身。 */
function fakeRibbon() {
  const calls = []
  return {
    calls,
    setTabEnabled(id, enabled) {
      calls.push([id, enabled])
      return RESULT_TAB_IDS.includes(id)
    },
  }
}

test('晚注册的页签：ribbon.onTabsChanged 一到就同步（重试窗口之外也不能漏）', () => {
  // 复现装配顺序：工作台先同步时「构件设计」页签尚未注册，稍后才出现。
  // 没有 onTabsChanged 钩子时它永远不会被禁用。
  const listeners = []
  const calls = []
  const registered = new Set([RESULT_TAB_ID])
  const ribbon = {
    calls,
    setTabEnabled(id, enabled) {
      calls.push([id, enabled])
      return registered.has(id)
    },
    onTabsChanged(listener) {
      listeners.push(listener)
      return () => {
        const index = listeners.indexOf(listener)
        if (index >= 0) listeners.splice(index, 1)
      }
    },
  }
  const store = {
    state: { document: null, stale: false, run: null },
    subscribe: () => () => {},
  }
  const gate = createResultTabGate({ api: { shell: { ribbon } }, store })
  assert.equal(calls.every(([, enabled]) => enabled === false), true, '首屏：两个页签都该禁用（命中与否都传 false）')

  // 页签晚注册：页签集合变了 → 通知 → gate 必须重新同步一次。
  registered.add(MEMBER_DESIGN_TAB_ID)
  for (const listener of [...listeners]) listener()
  const lastHits = calls.slice(-RESULT_TAB_IDS.length)
  assert.deepEqual(lastHits.map(([id]) => id), [...RESULT_TAB_IDS], '重新同步覆盖两个页签')
  assert.deepEqual(
    lastHits,
    [
      ['result', false],
      ['member-design', false],
    ],
    '无文档且无结果时两个页签保持禁用',
  )
  gate.dispose()
  assert.equal(listeners.length, 0, 'dispose 必须退订，避免泄漏')
})

test('id 契约：结果页签与共享构件设计页签', () => {
  assert.deepEqual([...RESULT_TAB_IDS], ['result', 'member-design'])
  assert.equal(RESULT_TAB_ID, 'result')
  assert.equal(MEMBER_DESIGN_TAB_ID, 'member-design')
})

test('判据：没有文档 / 未求解 / 结果过期 → 禁用；有结果且不过期 → 启用', () => {
  // 1) 没有文档（即使有残留结果也不该放行）
  assert.deepEqual(resultTabsAvailability({ document: null, stale: false, run: solvedState().run }), {
    enabled: false,
    hasDocument: false,
    hasResults: true,
  })
  assert.equal(resultTabsAvailability(undefined).enabled, false)
  assert.equal(resultTabsAvailability(null).enabled, false)

  // 2) 有文档、未求解
  assert.equal(resultTabsAvailability({ document: {}, stale: false, run: undefined }).enabled, false)

  // 3) 结果 hash 与当前模型不符：服务端把 stale 置真（客户端不重算 hash）
  assert.equal(resultTabsAvailability(solvedState({ stale: true })).enabled, false)
  //    求解状态机也说过期（markAnalysisStale 不一定同步 stale 字段）→ 同样禁用
  assert.equal(
    resultTabsAvailability(solvedState({ analysisStatus: { phase: 'stale' } })).enabled,
    false,
    'analysisStatus.phase=stale 与 stale 是同一份状态模型，取更保守的一个',
  )
  assert.equal(
    resultTabsAvailability(solvedState({ analysisStatus: { phase: 'done' } })).enabled,
    true,
  )

  // 4) 结果对象存在但没有可展示内容（空 cases / 无模态）→ 仍算"没有结果"
  assert.equal(
    resultTabsAvailability({ document: {}, stale: false, run: { inputHash: 'h', result: {} } })
      .enabled,
    false,
  )

  // 5) 有结果内容但缺 inputHash：无法证明它与当前文档一致 → 按不可用（fail-closed）
  assert.equal(
    resultTabsAvailability({
      document: {},
      stale: false,
      run: { result: { cases: { 恒载: {} } } },
    }).enabled,
    false,
  )

  // 6) 有文档 + 有结果（带 inputHash）+ 不过期 → 启用；模态结果也算有结果
  assert.equal(resultTabsAvailability(solvedState()).enabled, true)
  assert.equal(
    resultTabsAvailability({
      document: {},
      stale: false,
      run: {
        inputHash: 'h',
        result: {
          cases: { 模态: { kind: 'modal', modal: { frequencies: [1] } } },
          combinations: {},
        },
      },
    }).enabled,
    true,
  )
})

test('显式 ignored 荷载 warning：结果页仍可用，构件设计页签仍可用', () => {
  const ignored = solvedState({
    documentIssues: [
      {
        severity: 'warning',
        code: 'temperature-load-ignored',
        message: '荷载样式 恒载 第 1 条温度荷载设置了 ignored=true：不参与任何工况。',
      },
    ],
  })
  const availability = resultTabsAvailability(ignored)
  assert.equal(availability.enabled, true, '结果仍可查看')

  const ribbon = fakeRibbon()
  applyResultTabAvailability(ribbon, ignored)
  assert.deepEqual(ribbon.calls, [
    ['result', true],
    ['member-design', true],
  ])

  // 没有求解结果时：结果页禁用，但设计页签仍可进入（忽略荷载不阻断）。
  const noRunRibbon = fakeRibbon()
  applyResultTabAvailability(noRunRibbon, {
    document: {},
    stale: false,
    run: undefined,
    documentIssues: ignored.documentIssues,
  })
  assert.deepEqual(noRunRibbon.calls, [
    ['result', false],
    ['member-design', true],
  ])

  // 警告消失后行为不变。
  const ribbon2 = fakeRibbon()
  applyResultTabAvailability(ribbon2, solvedState({ documentIssues: [] }))
  assert.deepEqual(ribbon2.calls, [
    ['result', true],
    ['member-design', true],
  ])
})

test('自动忽略的派生 warning：结果页与构件设计页签都仍可用', () => {
  const state = solvedState({
    warnings: [
      {
        severity: 'warning',
        code: 'temperature-load-auto-ignored',
        message: '样式 温度 的 loads[0] 在构件 7 上被自动忽略：只导荷面没有派生单元。',
        member: 7,
      },
    ],
  })
  const availability = resultTabsAvailability(state)
  assert.equal(availability.enabled, true, '已求解结果仍可查看')

  const ribbon = fakeRibbon()
  applyResultTabAvailability(ribbon, state)
  assert.deepEqual(ribbon.calls, [
    ['result', true],
    ['member-design', true],
  ])
})

test('apply：一次同步结果页签与构件设计页签，命中情况原样返回；旧宿主返回 null', () => {
  const ribbon = fakeRibbon()
  const result = applyResultTabAvailability(ribbon, solvedState())
  assert.ok(result !== null)
  assert.equal(result.enabled, true)
  assert.deepEqual(result.hits, { result: true, 'member-design': true })
  assert.deepEqual(ribbon.calls, [
    ['result', true],
    ['member-design', true],
  ])

  const disabled = fakeRibbon()
  applyResultTabAvailability(disabled, { document: {}, stale: false, run: undefined })
  assert.deepEqual(disabled.calls, [
    ['result', false],
    ['member-design', true],
  ])

  const noDoc = fakeRibbon()
  applyResultTabAvailability(noDoc, { document: null, stale: false, run: undefined })
  assert.deepEqual(noDoc.calls, [
    ['result', false],
    ['member-design', false],
  ])

  // 功能区没有 setTabEnabled（旧宿主）：不抛、明确返回 null
  assert.equal(applyResultTabAvailability({}, solvedState()), null)
  assert.equal(applyResultTabAvailability(null, solvedState()), null)
})

test('gate：store 变化时自动禁用 / 恢复（求解前 → 求解后 → 编辑后过期）', () => {
  const listeners = []
  const store = {
    state: { document: { name: '模型' }, stale: false, run: undefined },
    subscribe(listener) {
      listeners.push(listener)
      return () => {
        const index = listeners.indexOf(listener)
        if (index >= 0) listeners.splice(index, 1)
      }
    },
  }
  const ribbon = fakeRibbon()
  const api = { shell: { ribbon } }
  const gate = createResultTabGate({ api, store })

  // 首屏立即同步：有文档未求解 → 仅结果页禁用，设计页保持可用以配置前置参数
  assert.equal(gate.enabled, false)
  assert.equal(ribbon.calls.length, 2)
  assert.deepEqual(ribbon.calls, [
    ['result', false],
    ['member-design', true],
  ])

  // 求解完成（store 通知）→ 自动恢复
  store.state = solvedState()
  for (const listener of [...listeners]) listener(store.state)
  assert.equal(gate.enabled, true)
  assert.deepEqual(ribbon.calls.slice(-2), [
    ['result', true],
    ['member-design', true],
  ])

  // 编辑文档 → 服务端置 stale → 结果页重新禁用，设计页仍可调整参数
  store.state = { ...solvedState(), stale: true }
  for (const listener of [...listeners]) listener(store.state)
  assert.equal(gate.enabled, false)
  assert.deepEqual(ribbon.calls.slice(-2), [
    ['result', false],
    ['member-design', true],
  ])

  // dispose 后不再响应
  gate.dispose()
  assert.equal(listeners.length, 0)
  store.state = solvedState()
  for (const listener of [...listeners]) listener(store.state)
  assert.equal(gate.enabled, false)
})
