/**
 * 连接（Link）在模型树 / 属性面板里的纯函数契约。
 *
 * 锁的是用户能看到的与跨包边界：
 *  - 连接只显示已引用的连接属性；未设置 / 缺失时明确提示，不回退六刚度；
 *  - 属性面板的悬空告警**只过滤服务端 `warnings`**（按 `code` + `linkId`），
 *    不按文档几何重算——单一数据源是这次的债务清理目标；
 *  - 编辑/删除经窗口事件交给视口；没人接住时**如实提示**，不静默。
 */
import assert from 'node:assert/strict'
import test from 'node:test'

import {
  LINK_DELETE_EVENT,
  LINK_EDIT_EVENT,
  linkAxesText,
  linkBetaText,
  linkGroundText,
  linkPropertyBriefText,
  linkPropertyRowsOf,
  linkTreeDetail,
  linkTreeLabel,
  linkWarnings,
  requestLinkDelete,
  requestLinkEdit,
} from '../link-model.js'
import { t } from '../i18n.js'

const validStiffness = [0, 0, 1e6, 0, 0, 0]

const linkProperties = [
  {
    id: 'lp-1',
    name: '弹簧',
    type: 'linear',
    directions: {
      U1: { effectiveStiffness: 5, effectiveDamping: 2 },
      U3: { effectiveStiffness: 1e6 },
      R1: { effectiveStiffness: 0, fixed: true },
    },
  },
  {
    id: 'lp-2',
    name: '耦合',
    type: 'coupled-linear',
    directions: {},
    coupledStiffness: Array.from({ length: 36 }, (_, index) => (index === 0 ? 1e6 : 0)),
  },
]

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

/**
 * v7 的 Link：`members` 里的 `kind: 'link'`，两端是 joint 引用。
 * 显示层要经 `document.joints` 才能拿到坐标；编辑端点仍收 v6 `positions`。
 */
function sampleLink(overrides = {}) {
  return {
    id: 12,
    name: '端部弹簧',
    kind: 'link',
    joints: [1, 2],
    linkPropertyId: 'lp-1',
    ...overrides,
  }
}

function linkDocument(link = sampleLink(), properties = linkProperties) {
  return {
    formatVersion: 7,
    joints: [
      { id: 1, coords: [6, 0, 4] },
      { id: 2, coords: [6, 0, 3.999] },
    ],
    members: [link],
    supports: [],
    groups: [],
    linkProperties: properties,
  }
}

/** 服务端 `/api/struct/state.warnings` 里的一条悬空端点告警。 */
function danglingWarning(linkId) {
  return {
    code: 'link-dangling-endpoint',
    message: `连接单元 #2（Link ${linkId}）的端点 j ……`,
    field: `links[${linkId}].positions[1]`,
    severity: 'warning',
    linkId,
    end: 'j',
  }
}

test('linkTreeDetail：两端坐标（joint → coords）+ 连接属性摘要；未设置 / 缺失明确提示', () => {
  const document = linkDocument()
  assert.equal(
    linkTreeDetail(document, document.members[0]),
    '连接属性：弹簧（线性） · (6, 0, 4) ↔ (6, 0, 3.999)',
  )
  // 即使旧文档还留着 stiffness，树里也只显示连接属性引用的状态。
  const unset = linkDocument(sampleLink({ linkPropertyId: undefined, stiffness: validStiffness }))
  assert.equal(
    linkTreeDetail(unset, unset.members[0]),
    '未设置（请在连接编辑中选择连接属性） · (6, 0, 4) ↔ (6, 0, 3.999)',
  )
  const missing = linkDocument(sampleLink({ linkPropertyId: 'gone', stiffness: validStiffness }))
  assert.match(linkTreeDetail(missing, missing.members[0]), /属性 #gone（不在文档中）/)
  // 缺字段不抛；坐标用破折号，摘要给出未设置提示。
  assert.doesNotThrow(() => linkTreeDetail(document, { id: 1 }))
})

test('linkTreeLabel：缺 id 不显示 #undefined', () => {
  assert.equal(linkTreeLabel(sampleLink()), '连接 #12')
  assert.equal(linkTreeLabel({}), '连接 #?')
})

test('v10 Link 字段显示：β 用度、显式局部轴、1-joint 落地', () => {
  assert.equal(linkBetaText({ beta: Math.PI / 2 }), '90°')
  assert.equal(linkBetaText({}), '0°')
  assert.equal(
    linkAxesText({ linkAxes: { x: [1, 0, 0], y: [0, 1, 0] } }),
    'x 轴 (1.000, 0.000, 0.000) · y 轴 (0.000, 1.000, 0.000)',
  )
  assert.equal(linkAxesText({}), undefined)
  assert.equal(linkGroundText({ joints: [1], linkGround: true }), '是（1 节点，j 端接地）')
  assert.equal(linkGroundText({ joints: [1, 2] }), undefined)
})

test('linkPropertyRowsOf：linkPropertyId 解析 document.linkProperties（linear / fixed / 耦合矩阵）', () => {
  const link = sampleLink({ linkPropertyId: 'lp-1' })
  const document = {
    ...linkDocument(link),
    linkProperties: [
      {
        id: 'lp-1',
        name: '弹簧',
        type: 'linear',
        directions: {
          U1: { effectiveStiffness: 5, effectiveDamping: 2 },
          U3: { effectiveStiffness: 1e6 },
          R1: { effectiveStiffness: 0, fixed: true },
        },
      },
      {
        id: 'lp-2',
        name: '耦合',
        type: 'coupled-linear',
        directions: {},
        coupledStiffness: Array.from({ length: 36 }, (_, index) => (index === 0 ? 1e6 : 0)),
      },
    ],
  }
  const rows = linkPropertyRowsOf(document, link)
  const labels = rows.map((row) => row.label)
  assert.ok(labels.includes('类型'))
  assert.ok(labels.includes('属性编号'))
  assert.ok(labels.includes('方向 U1'))
  assert.ok(labels.includes('方向 R1'))
  assert.equal(rows.find((row) => row.label === '类型').value, '线性')
  assert.match(rows.find((row) => row.label === '方向 U1').value, /ke=5 N\/m/)
  assert.match(rows.find((row) => row.label === '方向 U1').value, /ce=2 N·s\/m/)
  assert.match(rows.find((row) => row.label === '方向 R1').value, /固结/)
  assert.match(rows.find((row) => row.label === '方向 R1').value, /N·m\/rad/)
  // 没有 linkPropertyId：明确显示"未设置"，不回退到旧六刚度。
  const unset = linkPropertyRowsOf(
    document,
    sampleLink({ linkPropertyId: undefined, stiffness: validStiffness }),
  )
  assert.deepEqual(unset, [
    {
      label: t('workbench.link.property'),
      value: t('workbench.link.property-unset'),
    },
  ])
  assert.equal(linkPropertyBriefText(document, { id: 12 }), t('workbench.link.property-unset'))

  const coupledRows = linkPropertyRowsOf(document, sampleLink({ linkPropertyId: 'lp-2' }))
  assert.match(coupledRows.find((row) => row.label === '耦合刚度矩阵').value, /K11=1e6/)
  // 悬空引用如实显示"不在文档中"，不回退到 stiffness。
  const missing = linkPropertyRowsOf(document, sampleLink({ linkPropertyId: 'nope' }))
  assert.match(missing[0].value, /属性 #nope（不在文档中）/)
  assert.match(linkPropertyBriefText(document, sampleLink({ linkPropertyId: 'lp-1' })), /弹簧（线性）/)
  assert.match(linkTreeDetail(document, document.members[0]), /连接属性：弹簧（线性）/)
})

test('悬空告警：只过滤服务端 warnings 里属于该 Link 的 link-dangling-endpoint', () => {
  const warnings = [
    danglingWarning(12),
    danglingWarning(13),
    // 其它 code 不能被当成悬空；同一条 Link 的变截面告警也不该混进来。
    { code: 'taper-section-property-interpolation', message: '插值', field: 'members[1]', severity: 'warning' },
  ]
  const matched = linkWarnings(warnings, 12)
  assert.equal(matched.length, 1, '只应命中 Link 12 的那一条')
  assert.equal(matched[0].code, 'link-dangling-endpoint')
  assert.equal(matched[0].linkId, 12)
  assert.deepEqual(matched[0].end, 'j')
})

test('悬空告警：没有服务端 warning / 清单读不到 / 畸形输入 → 空清单且不抛', () => {
  // 关键行为：文档几何上"看起来悬空"不构成告警——函数根本不接收文档。
  assert.deepEqual(linkWarnings([danglingWarning(13)], 12), [], '别的 Link 的告警不串门')
  assert.deepEqual(linkWarnings(undefined, 12), [], 'undefined = 读不到，不是"有告警"')
  assert.deepEqual(linkWarnings([], 12), [], '空数组 = 派生了、没有告警')
  for (const bad of [null, {}, 'x', [null], [{}], [{ code: 'link-dangling-endpoint' }]]) {
    assert.doesNotThrow(() => linkWarnings(bad, 12))
  }
  assert.deepEqual(linkWarnings([danglingWarning(12)], undefined), [], '没有选中 Link 时不猜')
  assert.deepEqual(linkWarnings([danglingWarning(12)], 0), [], '非法 id 不匹配')
})

test('requestLinkEdit：派发 bio:struct-link-edit；接住返回 true', () => {
  const target = fakeWindow()
  // 即使旧文档里还残留 stiffness，跨包副本也不携带它。
  const link = sampleLink({ stiffness: validStiffness })
  const document = linkDocument(link)
  assert.equal(requestLinkEdit({ document }, document.members[0], target), true)
  assert.equal(target.events.length, 1)
  assert.equal(target.events[0].type, LINK_EDIT_EVENT)
  // 视口对话框仍收 v6 的 positions；v7 的 joints 在边界上换算成坐标。
  assert.deepEqual(target.events[0].detail.link, {
    id: 12,
    name: '端部弹簧',
    positions: [
      [6, 0, 4],
      [6, 0, 3.999],
    ],
    linkPropertyId: 'lp-1',
  })
  assert.equal('stiffness' in target.events[0].detail.link, false)
})

test('requestLinkEdit：v10 字段（β / linkAxes / linkGround / linkPropertyId）随值副本传给视口', () => {
  const target = fakeWindow()
  const link = sampleLink({
    joints: [1],
    linkGround: true,
    beta: 0.25,
    linkAxes: { x: [1, 0, 0], y: [0, 1, 0] },
    linkPropertyId: 'lp-1',
  })
  const document = linkDocument(link)
  assert.equal(requestLinkEdit({ document }, document.members[0], target), true)
  const sent = target.events[0].detail.link
  assert.equal(sent.beta, 0.25)
  assert.deepEqual(sent.linkAxes, { x: [1, 0, 0], y: [0, 1, 0] })
  assert.equal(sent.linkGround, true)
  assert.equal(sent.linkPropertyId, 'lp-1')
  // 副本深拷贝：修改事件里的方向向量不污染文档。
  sent.linkAxes.x[0] = 9
  assert.equal(link.linkAxes.x[0], 1)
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

test('requestLinkDelete：先二次确认；拒绝则不派发', async () => {
  const target = fakeWindow()
  const asked = []
  const view = { api: { confirm: (message) => (asked.push(message), false) } }
  assert.equal(await requestLinkDelete(view, sampleLink(), target), false)
  assert.equal(asked.length, 1)
  assert.match(asked[0], /确定删除连接 #12/)
  assert.equal(target.events.length, 0)
})

test('requestLinkDelete：确认后派发 bio:struct-link-delete；接住返回 true', async () => {
  const target = fakeWindow()
  const view = { api: { confirm: () => true } }
  assert.equal(await requestLinkDelete(view, sampleLink(), target), true)
  assert.equal(target.events.length, 1)
  assert.equal(target.events[0].type, LINK_DELETE_EVENT)
  assert.deepEqual(target.events[0].detail.id, 12)
})

test('requestLinkDelete：没人接住 → 提示原因；确认抛错也不让界面崩', async () => {
  const notices = []
  const view = {
    api: {
      confirm: () => {
        throw new Error('对话框炸了')
      },
      notify: (message, level) => notices.push({ message, level }),
    },
  }
  assert.equal(await requestLinkDelete(view, sampleLink(), fakeWindow()), false, '确认框抛错按"不删"处理')

  const unhandled = fakeWindow({ handledBy: () => false })
  const view2 = {
    api: { confirm: () => true, notify: (message, level) => notices.push({ message, level }) },
  }
  assert.equal(await requestLinkDelete(view2, sampleLink(), unhandled), false)
  assert.match(notices.at(-1).message, /无法删除连接/)
})
