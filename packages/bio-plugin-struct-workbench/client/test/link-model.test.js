/**
 * 连接（Link）在模型树 / 属性面板里的纯函数契约。
 *
 * 锁的是用户能看到的与跨包边界：
 *  - 刚度摘要只列非零项、单位区分平动/转动；
 *  - 6 个刚度行里 0 显示为"不连接"；
 *  - 悬空端点判定与派生一致（只被该 Link 引用 + 无构件 + 无支座）；
 *  - 编辑/删除经窗口事件交给视口；没人接住时**如实提示**，不静默。
 */
import assert from 'node:assert/strict'
import test from 'node:test'

import {
  LINK_DELETE_EVENT,
  LINK_EDIT_EVENT,
  danglingLinkWarnings,
  linkStiffnessRows,
  linkStiffnessSummary,
  linkTreeDetail,
  linkTreeLabel,
  requestLinkDelete,
  requestLinkEdit,
} from '../link-model.js'

const validStiffness = [0, 0, 1e6, 0, 0, 0]

/** 带事件记录的 window 替身；`handledBy` 模拟视口接住请求。 */
function fakeWindow({ handledBy = () => true } = {}) {
  const events = []
  return {
    events,
    dispatchEvent(event) {
      events.push(event)
      // 视口监听器会在事件里写 handled；这里按测试意图模拟。
      event.detail.handled = handledBy(event) === true
      return true
    },
  }
}

function sampleLink(overrides = {}) {
  return {
    id: 12,
    name: '端部弹簧',
    positions: [
      [6, 0, 4],
      [6, 0, 3.999],
    ],
    stiffness: validStiffness,
    ...overrides,
  }
}

function sampleDocument(overrides = {}) {
  return {
    members: [
      {
        id: 1,
        kind: 'beam',
        points: [
          [0, 0, 4],
          [6, 0, 4],
        ],
      },
    ],
    supports: [],
    links: [],
    ...overrides,
  }
}

test('linkStiffnessSummary：只列非零分量，平动 N/m / 转动 N·m/rad', () => {
  assert.equal(linkStiffnessSummary(sampleLink()), 'k3=1e6 N/m')
  assert.equal(
    linkStiffnessSummary(sampleLink({ stiffness: [0, 0, 1e6, 0, 0, 2.5e5] })),
    'k3=1e6 N/m · k6=2.5e5 N·m/rad',
  )
  assert.equal(
    linkStiffnessSummary(sampleLink({ stiffness: [0, 0, 0, 0, 0, 0] })),
    '刚度全为 0（不连接）',
  )
  assert.equal(linkStiffnessSummary(null), '刚度全为 0（不连接）')
})

test('linkTreeDetail：两端坐标 + 刚度摘要', () => {
  assert.equal(
    linkTreeDetail(sampleLink()),
    '两端 (6.000, 0.000, 4.000) ↔ (6.000, 0.000, 3.999) · k3=1e6 N/m',
  )
  // 缺字段不抛；坐标用破折号，摘要说"不连接"。
  assert.doesNotThrow(() => linkTreeDetail({ id: 1 }))
})

test('linkStiffnessRows：0 显示"不连接"，非零带单位；6 行顺序固定', () => {
  const rows = linkStiffnessRows(sampleLink({ stiffness: [1, 0, 1e6, 0, 2.5e5, 0] }))
  assert.deepEqual(
    rows.map((row) => `${row.axis}:${row.value}`),
    [
      'UX:1 N/m',
      'UY:不连接',
      'UZ:1e6 N/m',
      'RX:不连接',
      'RY:2.5e5 N·m/rad',
      'RZ:不连接',
    ],
  )
  assert.deepEqual(
    rows.map((row) => row.kind),
    ['translation', 'translation', 'translation', 'rotation', 'rotation', 'rotation'],
  )
})

test('linkTreeLabel：缺 id 不显示 #undefined', () => {
  assert.equal(linkTreeLabel(sampleLink()), '连接 #12')
  assert.equal(linkTreeLabel({}), '连接 #?')
})

test('悬空端点：一端自由 → link-dangling-endpoint；两端在构件上 → 不报', () => {
  const warnings = danglingLinkWarnings(sampleDocument(), sampleLink())
  assert.equal(warnings.length, 1)
  assert.equal(warnings[0].code, 'link-dangling-endpoint')
  assert.equal(warnings[0].end, 'j')
  assert.match(warnings[0].message, /连接 #12/)
  assert.match(warnings[0].message, /MATRIX_SINGULAR/)

  assert.deepEqual(
    danglingLinkWarnings(
      sampleDocument(),
      sampleLink({ positions: [[6, 0, 4], [0, 0, 4]] }),
    ),
    [],
  )
  // 同节点自连接不重复报悬空。
  assert.deepEqual(
    danglingLinkWarnings(
      sampleDocument(),
      sampleLink({ positions: [[6, 0, 4], [6, 0, 4]] }),
    ),
    [],
  )
})

test('悬空端点：被另一条 Link 共享的端点不算悬空；畸形输入不抛', () => {
  const document = sampleDocument({
    members: [{ id: 1, kind: 'beam', points: [[0, 0, 4], [1, 0, 4]] }],
    links: [
      { id: 1, positions: [[2, 0, 4], [3, 0, 4]], stiffness: validStiffness },
      { id: 2, positions: [[2, 0, 4], [4, 0, 4]], stiffness: validStiffness },
    ],
  })
  const warnings = danglingLinkWarnings(document, document.links[0])
  assert.equal(warnings.length, 1)
  assert.equal(warnings[0].end, 'j')

  for (const bad of [null, {}, { members: [null], links: [null], supports: [null] }]) {
    assert.doesNotThrow(() => danglingLinkWarnings(bad, sampleLink()))
  }
  assert.deepEqual(danglingLinkWarnings(null, null), [])
})

test('requestLinkEdit：派发 bio:struct-link-edit；接住返回 true', () => {
  const target = fakeWindow()
  assert.equal(requestLinkEdit({}, sampleLink(), target), true)
  assert.equal(target.events.length, 1)
  assert.equal(target.events[0].type, LINK_EDIT_EVENT)
  assert.deepEqual(target.events[0].detail.link, sampleLink())
  // 传出去的是值副本：接收方改不动面板里的 Link。
  target.events[0].detail.link.stiffness[2] = 0
  assert.equal(sampleLink().stiffness[2], 1e6)
})

test('requestLinkEdit：没有视口接住 → 返回 false 并提示原因（不静默）', () => {
  const notices = []
  const target = fakeWindow({ handledBy: () => false })
  const view = { api: { notify: (message, level) => notices.push({ message, level }) } }
  assert.equal(requestLinkEdit(view, sampleLink(), target), false)
  assert.equal(notices.length, 1)
  assert.match(notices[0].message, /没有连接编辑器/)
  assert.equal(notices[0].level, 'error')
  // 非法 id 不派发。
  assert.equal(requestLinkEdit(view, { id: 0 }, target), false)
})

test('requestLinkDelete：先二次确认；拒绝则不派发', () => {
  const target = fakeWindow()
  const asked = []
  const view = { api: { confirm: (message) => (asked.push(message), false) } }
  assert.equal(requestLinkDelete(view, sampleLink(), target), false)
  assert.equal(asked.length, 1)
  assert.match(asked[0], /确定删除连接 #12/)
  assert.equal(target.events.length, 0)
})

test('requestLinkDelete：确认后派发 bio:struct-link-delete；接住返回 true', () => {
  const target = fakeWindow()
  const view = { api: { confirm: () => true } }
  assert.equal(requestLinkDelete(view, sampleLink(), target), true)
  assert.equal(target.events.length, 1)
  assert.equal(target.events[0].type, LINK_DELETE_EVENT)
  assert.deepEqual(target.events[0].detail.id, 12)
})

test('requestLinkDelete：没人接住 → 提示原因；确认抛错也不让界面崩', () => {
  const notices = []
  const view = {
    api: {
      confirm: () => {
        throw new Error('对话框炸了')
      },
      notify: (message, level) => notices.push({ message, level }),
    },
  }
  assert.equal(requestLinkDelete(view, sampleLink(), fakeWindow()), false, '确认框抛错按"不删"处理')

  const unhandled = fakeWindow({ handledBy: () => false })
  const view2 = {
    api: { confirm: () => true, notify: (message, level) => notices.push({ message, level }) },
  }
  assert.equal(requestLinkDelete(view2, sampleLink(), unhandled), false)
  assert.match(notices.at(-1).message, /无法删除连接/)
})
