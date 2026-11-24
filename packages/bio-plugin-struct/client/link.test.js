/**
 * 连接（Link）纯函数的契约测试。
 *
 * 锁的是**决策点**（不是渲染外观）：
 *  - 刚度校验：全 0 / 负值 / 非有限 / 个数错 → 各自的问题与字段；
 *  - 请求体形状：create 省略空名称、update 用 `name:null` 清除；
 *  - 编辑预填与摘要：只列非零分量、平动/转动单位不同；
 *  - 同节点自连接：按结点容差量化后判断（允许，但界面要提示）；
 *  - 悬空端点：只被该 Link 引用 + 无构件 + 无支座 → `link-dangling-endpoint`，
 *    与 `derive.ts` 的判定一致（两端都在构件上时**不**报）。
 */
import assert from 'node:assert/strict'
import test from 'node:test'

import {
  LINK_AXES,
  createLinkPayload,
  danglingEndpointWarnings,
  endpointLine,
  endpointTargetText,
  formatLinkPoint,
  formatStiffnessNumber,
  isSelfConnection,
  linkNodeKey,
  stiffnessFromInputs,
  stiffnessFromLink,
  stiffnessSummary,
  updateLinkPayload,
} from './link.js'

const validStiffness = [0, 0, 1e6, 0, 0, 0]

/** 一根悬臂梁 (0,0,4)–(6,0,4)；Link 端点可按坐标与它合并。 */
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

test('LINK_AXES：顺序与单位固定（UL 平动 N/m，转动 N·m/rad）', () => {
  assert.deepEqual(
    LINK_AXES.map((spec) => `${spec.key}:${spec.axis}:${spec.unit}`),
    [
      'k1:UX:N/m',
      'k2:UY:N/m',
      'k3:UZ:N/m',
      'k4:RX:N·m/rad',
      'k5:RY:N·m/rad',
      'k6:RZ:N·m/rad',
    ],
  )
})

test('stiffnessFromInputs：全 0 拒绝（等于没建），错误一次列出', () => {
  const result = stiffnessFromInputs(['0', '0', '0', '0', '0', '0'])
  assert.equal(result.ok, false)
  assert.equal(result.issues.length, 1)
  assert.equal(result.issues[0].field, 'stiffness')
  assert.match(result.issues[0].message, /6 个刚度全是 0/)
})

test('stiffnessFromInputs：负值与非有限各自点名轴；其余分量不受牵连', () => {
  const result = stiffnessFromInputs(['0', '-5', '1e6', 'NaN', 'Infinity', ''])
  assert.equal(result.ok, false)
  assert.deepEqual(
    result.issues.map((issue) => issue.field),
    ['stiffness[1]', 'stiffness[3]', 'stiffness[4]'],
  )
  assert.match(result.issues[0].message, /刚度 UY 不能为负/)
  assert.match(result.issues[1].message, /刚度 RX = NaN 不是有限数/)
  assert.match(result.issues[2].message, /刚度 RY = Infinity 不是有限数/)
})

test('stiffnessFromInputs：字符串/数字混用、空串按 0、常规值通过', () => {
  const result = stiffnessFromInputs(['0', 0, '1e6', ' 2.5 ', 0, 0])
  assert.equal(result.ok, true)
  assert.deepEqual(result.stiffness, [0, 0, 1e6, 2.5, 0, 0])
})

test('stiffnessFromInputs：个数不是 6 → 明确报"必须 6 个"，不猜缺的分量', () => {
  for (const bad of [undefined, null, [], [0, 0, 1e6], 'nope']) {
    const result = stiffnessFromInputs(bad)
    assert.equal(result.ok, false)
    assert.match(result.issues[0].message, /恰好是 6 个数/)
  }
})

test('createLinkPayload：空名称省略；名称 trim；端点/刚度原样给', () => {
  const body = createLinkPayload({
    name: '  端部弹簧  ',
    positions: [
      [6, 0, 4],
      [6, 0, 3.999],
    ],
    stiffness: validStiffness,
  })
  assert.deepEqual(body, {
    action: 'create',
    link: {
      name: '端部弹簧',
      positions: [
        [6, 0, 4],
        [6, 0, 3.999],
      ],
      stiffness: [0, 0, 1e6, 0, 0, 0],
    },
  })

  const anonymous = createLinkPayload({
    name: '   ',
    positions: [
      [0, 0, 4],
      [6, 0, 4],
    ],
    stiffness: validStiffness,
  })
  assert.equal(Object.hasOwn(anonymous.link, 'name'), false, '空名称必须省略，不能发空串')
})

test('createLinkPayload：端点畸形直接抛可读错误（不发半截请求）', () => {
  assert.throws(
    () =>
      createLinkPayload({
        positions: [[0, 0, 4], [0, 0, Number.NaN]],
        stiffness: validStiffness,
      }),
    /端点坐标缺失或非法/,
  )
  assert.throws(
    () => createLinkPayload({ positions: [[0, 0, 4]], stiffness: validStiffness }),
    /端点坐标缺失或非法/,
  )
})

test('updateLinkPayload：空名称用 null 清除（服务端不接受空串）；id 必须正整数', () => {
  assert.deepEqual(updateLinkPayload(12, { name: '', stiffness: validStiffness }), {
    action: 'update',
    id: 12,
    patch: { name: null, stiffness: [0, 0, 1e6, 0, 0, 0] },
  })
  assert.deepEqual(updateLinkPayload(12, { name: ' x ', stiffness: validStiffness }).patch.name, 'x')
  for (const bad of [0, -1, 1.5, '12', undefined]) {
    assert.throws(() => updateLinkPayload(bad, { name: '', stiffness: validStiffness }), /正整数/)
  }
})

test('stiffnessFromLink：编辑模式预填 6 个字符串；非有限值给空串', () => {
  assert.deepEqual(stiffnessFromLink({ stiffness: [0, 0, 1e6, 0, 0, 0] }), [
    '0',
    '0',
    '1000000',
    '0',
    '0',
    '0',
  ])
  assert.deepEqual(stiffnessFromLink({ stiffness: [0, Number.NaN, 2] }), [
    '0',
    '',
    '2',
    '',
    '',
    '',
  ])
  assert.deepEqual(stiffnessFromLink({}), ['', '', '', '', '', ''])
})

test('stiffnessSummary：只列非零项，平动/转动单位区分', () => {
  assert.equal(stiffnessSummary([0, 0, 1e6, 0, 0, 0]), 'k3=1e6 N/m')
  assert.equal(
    stiffnessSummary([0, 0, 1e6, 0, 0, 2.5e5]),
    'k3=1e6 N/m · k6=2.5e5 N·m/rad',
  )
  assert.equal(stiffnessSummary([0, 0, 0, 0, 0, 0]), '不连接')
  assert.equal(stiffnessSummary(undefined), '不连接')
})

test('formatStiffnessNumber / formatLinkPoint：与任务示例同形', () => {
  assert.equal(formatStiffnessNumber(1e6), '1e6')
  assert.equal(formatStiffnessNumber(2e6), '2e6')
  assert.equal(formatStiffnessNumber(1000), '1000')
  assert.equal(formatStiffnessNumber(2.5), '2.5')
  assert.equal(formatStiffnessNumber(Number.NaN), '—')
  assert.equal(formatLinkPoint([6, 0, 4]), '(6.000, 0.000, 4.000)')
  assert.equal(formatLinkPoint([0, Number.NaN, 0]), '—')
})

test('linkNodeKey / isSelfConnection：按 1e-6 m 容差量化（与派生同规则）', () => {
  assert.equal(linkNodeKey([6, 0, 4]), linkNodeKey([6 + 4e-7, 0, 4]))
  assert.notEqual(linkNodeKey([6, 0, 4]), linkNodeKey([6 + 2e-6, 0, 4]))
  assert.equal(
    isSelfConnection([
      [6, 0, 4],
      [6 + 4e-7, 0, 4],
    ]),
    true,
  )
  assert.equal(
    isSelfConnection([
      [6, 0, 4],
      [6, 0, 3.999],
    ]),
    false,
  )
  assert.equal(isSelfConnection(null), false)
})

test('endpointTargetText / endpointLine：节点、构件端、网格、孤立节点各有说法', () => {
  assert.equal(endpointTargetText({ kind: 'node', id: 12 }), '节点 #12')
  assert.equal(
    endpointTargetText({ kind: 'endpoint', memberId: 3, end: 'j' }),
    '构件 #3 j 端',
  )
  assert.equal(endpointTargetText({ kind: 'grid' }), '网格点')
  assert.equal(endpointTargetText({ kind: 'isolated', index: 0 }), '孤立节点')
  assert.equal(endpointTargetText(null), '自由点')
  assert.equal(
    endpointLine(1, { kind: 'node', id: 12 }, [6, 0, 4]),
    '端点 1：节点 #12 (6.000, 0.000, 4.000)',
  )
})

test('悬空端点：一端自由 → 只有该端点报 link-dangling-endpoint', () => {
  const document = sampleDocument()
  const warnings = danglingEndpointWarnings(document, {
    id: 12,
    positions: [
      [6, 0, 4],
      [6, 0, 3.999],
    ],
    stiffness: validStiffness,
  })
  assert.equal(warnings.length, 1)
  assert.equal(warnings[0].code, 'link-dangling-endpoint')
  assert.equal(warnings[0].end, 'j')
  assert.match(warnings[0].message, /连接 #12/)
  assert.match(warnings[0].message, /端点 j/)
  assert.match(warnings[0].message, /\(6\.000, 0\.000, 3\.999\)/)
  assert.match(warnings[0].message, /MATRIX_SINGULAR/)
})

test('悬空端点：两端都落在构件上 / 同节点自连接 → 不报', () => {
  const document = sampleDocument()
  assert.deepEqual(
    danglingEndpointWarnings(document, {
      id: 1,
      positions: [
        [6, 0, 4],
        [0, 0, 4],
      ],
      stiffness: validStiffness,
    }),
    [],
    '梁两端都有构件刚度',
  )
  assert.deepEqual(
    danglingEndpointWarnings(document, {
      id: 1,
      positions: [
        [6, 0, 4],
        [6, 0, 4],
      ],
      stiffness: validStiffness,
    }),
    [],
    '同结点自连接交给 link-self-connection，不重复报悬空',
  )
})

test('悬空端点：支座锚在同一点 → 该端点不算悬空；被另一条 Link 共享也不算', () => {
  const document = sampleDocument({
    supports: [{ id: 3, target: { member: 1, end: 'j' }, preset: 'fixed' }],
  })
  const supported = danglingEndpointWarnings(document, {
    id: 1,
    positions: [
      [6, 0, 4],
      [6, 0, 3.999],
    ],
    stiffness: validStiffness,
  })
  assert.equal(supported.length, 1, '有支座的 i 端不悬空，只有自由端 j')
  assert.equal(supported[0].end, 'j')

  const shared = sampleDocument({
    members: [
      {
        id: 1,
        kind: 'beam',
        points: [
          [0, 0, 4],
          [1, 0, 4],
        ],
      },
    ],
    links: [
      { id: 1, positions: [[2, 0, 4], [3, 0, 4]], stiffness: validStiffness },
      { id: 2, positions: [[2, 0, 4], [4, 0, 4]], stiffness: validStiffness },
    ],
  })
  const warnings = danglingEndpointWarnings(shared, shared.links[0])
  assert.equal(warnings.length, 1, '共享端点 i 被两条 Link 引用，不算悬空；只有 j 悬空')
  assert.equal(warnings[0].end, 'j')
})

test('悬空端点：畸形文档 / 缺字段 / NaN 不抛异常（只返回空清单）', () => {
  for (const document of [null, {}, { members: [null], links: [null], supports: [null] }]) {
    assert.doesNotThrow(() =>
      danglingEndpointWarnings(document, {
        positions: [[0, 0, Number.NaN], [0, 0, 0]],
      }),
    )
  }
  assert.deepEqual(danglingEndpointWarnings(null, null), [])
})
