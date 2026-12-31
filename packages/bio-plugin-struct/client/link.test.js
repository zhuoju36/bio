/**
 * 连接（Link）纯函数的契约测试。
 *
 * 锁的是**决策点**（不是渲染外观）：
 *  - 刚度校验：全 0 / 负值 / 非有限 / 个数错 → 各自的问题与字段；
 *  - 请求体形状：create 省略空名称、update 用 `name:null` 清除；
 *  - 编辑预填与摘要：只列非零分量、平动/转动单位不同；
 *  - 同节点自连接：按结点容差量化后判断（允许，但界面要提示）；
 *  - 悬空端点：**只过滤服务端派生 warning**（`installDerivedWarnings`），
 *    不再按文档几何重算；文档几何"看起来悬空"不构成告警。
 */
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import test from 'node:test'

import {
  LINK_AXES,
  createLinkPayload,
  danglingEndpointWarnings,
  endpointLine,
  endpointTargetText,
  formatLinkPoint,
  formatStiffnessNumber,
  installDerivedWarnings,
  isSelfConnection,
  linkAxesFromInputs,
  linkAxesFromLink,
  linkBetaFromInput,
  linkBetaInputText,
  linkNodeKey,
  linkSpringPolyline,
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
        kind: 'frame',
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

test('createLinkPayload：空名称省略；名称 trim；两端按 joint id 提交', () => {
  const body = createLinkPayload({
    name: '  端部弹簧  ',
    jointIds: [12, 13],
    stiffness: validStiffness,
  })
  assert.deepEqual(body, {
    action: 'create',
    link: {
      name: '端部弹簧',
      joints: [12, 13],
      stiffness: [0, 0, 1e6, 0, 0, 0],
    },
  })

  const anonymous = createLinkPayload({
    name: '   ',
    jointIds: [21, 22],
    stiffness: validStiffness,
  })
  assert.equal(Object.hasOwn(anonymous.link, 'name'), false, '空名称必须省略，不能发空串')
})

test('createLinkPayload：端点 id 畸形直接抛可读错误（不发半截请求）', () => {
  assert.throws(
    () =>
      createLinkPayload({
        jointIds: [12, Number.NaN],
        stiffness: validStiffness,
      }),
    /端点坐标缺失或非法/,
  )
  assert.throws(
    () => createLinkPayload({ jointIds: [12], stiffness: validStiffness }),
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

test('v10 Link Angle：输入按度、文档存弧度；空串 = 0，非数报错', () => {
  assert.deepEqual(linkBetaFromInput(''), { ok: true, beta: 0 })
  const half = linkBetaFromInput('90')
  assert.equal(half.ok, true)
  assert.ok(Math.abs(half.beta - Math.PI / 2) < 1e-15)
  assert.equal(linkBetaFromInput('abc').ok, false)
  assert.match(linkBetaFromInput('abc').issues[0].message, /β/)
  assert.equal(linkBetaInputText({ beta: Math.PI / 2 }), '90')
  assert.equal(linkBetaInputText({}), '')
})

test('v10 显式局部轴：全空省略；非零 / 不平行校验；初值往返', () => {
  assert.deepEqual(linkAxesFromInputs({ x: ['', '', ''], y: ['', '', ''] }), { ok: true })
  const valid = linkAxesFromInputs({
    x: ['1', '0', '0'],
    y: ['0', '1', '0'],
  })
  assert.equal(valid.ok, true)
  assert.deepEqual(valid.linkAxes, { x: [1, 0, 0], y: [0, 1, 0] })
  assert.equal(linkAxesFromInputs({ x: ['1', '0', '0'], y: ['2', '0', '0'] }).ok, false)
  assert.equal(linkAxesFromInputs({ x: ['0', '0', '0'], y: ['0', '1', '0'] }).ok, false)
  assert.equal(linkAxesFromInputs({ x: ['1', '', ''], y: ['', '1', ''] }).ok, false)
  assert.deepEqual(linkAxesFromLink({ linkAxes: { x: [1, 2, 3], y: [0, 1, 0] } }), {
    x: ['1', '2', '3'],
    y: ['0', '1', '0'],
  })
  assert.deepEqual(linkAxesFromLink({}), { x: ['', '', ''], y: ['', '', ''] })
})

test('v10 createLinkPayload：引用 Link 属性时不写 stiffness；落地 Link 只收 1 个 joint', () => {
  const propertyLink = createLinkPayload({
    name: '隔震',
    jointIds: [12, 13],
    stiffness: validStiffness,
    linkPropertyId: 'lp-1',
    beta: Math.PI / 2,
    linkAxes: { x: [1, 0, 0], y: [0, 1, 0] },
  })
  assert.deepEqual(propertyLink, {
    action: 'create',
    link: {
      name: '隔震',
      joints: [12, 13],
      linkPropertyId: 'lp-1',
      beta: Math.PI / 2,
      linkAxes: { x: [1, 0, 0], y: [0, 1, 0] },
    },
  })
  assert.equal('stiffness' in propertyLink.link, false)

  const groundLink = createLinkPayload({
    name: '落地',
    jointIds: [12],
    stiffness: validStiffness,
    linkGround: true,
  })
  assert.deepEqual(groundLink.link.joints, [12])
  assert.equal(groundLink.link.linkGround, true)
  assert.throws(
    () =>
      createLinkPayload({
        jointIds: [12, 13],
        stiffness: validStiffness,
        linkGround: true,
      }),
    /只能有 1 个 joint/,
  )
})

test('v10 updateLinkPayload：可改 β / linkAxes / linkGround / joints / linkPropertyId', () => {
  const body = updateLinkPayload(12, {
    name: '改名',
    stiffness: validStiffness,
    joints: [21],
    beta: Math.PI / 4,
    linkAxes: { x: [1, 0, 0], y: [0, 1, 0] },
    linkGround: true,
  })
  assert.equal(body.action, 'update')
  assert.deepEqual(body.patch, {
    name: '改名',
    joints: [21],
    stiffness: validStiffness.map((value) => value),
    beta: Math.PI / 4,
    linkAxes: { x: [1, 0, 0], y: [0, 1, 0] },
    linkGround: true,
  })
  // 引用属性：不写 stiffness；清除引用用 null，同时回写六刚度。
  const byProperty = updateLinkPayload(12, {
    name: '改名',
    linkPropertyId: 'lp-1',
    stiffness: validStiffness,
  })
  assert.equal(byProperty.patch.linkPropertyId, 'lp-1')
  assert.equal('stiffness' in byProperty.patch, false)
  const cleared = updateLinkPayload(12, {
    name: '改名',
    linkPropertyId: null,
    stiffness: validStiffness,
  })
  assert.equal(cleared.patch.linkPropertyId, null)
  assert.deepEqual(cleared.patch.stiffness, validStiffness.map((value) => value))
  // 切到属性引用时显式清除旧 stiffness 简写；清除落地标志用 null。
  const trimmed = updateLinkPayload(12, {
    name: '改名',
    linkPropertyId: 'lp-1',
    stiffness: null,
    joints: [21, 22],
    linkGround: null,
  })
  assert.equal(trimmed.patch.linkPropertyId, 'lp-1')
  assert.equal(trimmed.patch.stiffness, null)
  assert.equal(trimmed.patch.linkGround, null)
  assert.deepEqual(trimmed.patch.joints, [21, 22])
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
  assert.equal(endpointTargetText({ kind: 'joint', jointId: 7 }), '节点 #7')
  assert.equal(endpointTargetText(null), '自由点')
  assert.equal(
    endpointLine(1, { kind: 'node', id: 12 }, [6, 0, 4]),
    '端点 1：节点 #12 (6.000, 0.000, 4.000)',
  )
})

test('悬空端点：只过滤服务端派生 warning，不看文档几何', () => {
  const warning = {
    code: 'link-dangling-endpoint',
    message: '连接单元 #2（Link 12）的端点 j ……求解会因 MATRIX_SINGULAR 失败。',
    field: 'links[12].positions[1]',
    severity: 'warning',
    linkId: 12,
    end: 'j',
  }
  const onBeam = sampleDocument()
  const link = {
    id: 12,
    // 文档几何：两端都落在梁端上（旧实现会判"不悬空"）。服务端说有 warning，
    // 客户端必须原样报告——单一数据源。
    positions: [
      [6, 0, 4],
      [0, 0, 4],
    ],
    stiffness: validStiffness,
  }
  try {
    installDerivedWarnings([warning])
    const warnings = danglingEndpointWarnings(onBeam, link)
    assert.equal(warnings.length, 1)
    assert.equal(warnings[0], warning, '必须原样返回服务端条目（含 message 原文）')

    // 别的 Link 不串门；没有 id 不猜。
    assert.deepEqual(
      danglingEndpointWarnings(onBeam, { ...link, id: 13 }),
      [],
      'Link 13 没有自己的 warning',
    )
    assert.deepEqual(danglingEndpointWarnings(onBeam, { positions: link.positions }), [])
  } finally {
    installDerivedWarnings(undefined)
  }

  // 文档几何"看起来悬空"（j 在梁外），但服务端没有 warning → 不报。
  // 这条是旧实现与派生规则分叉的地方：现在客户端不再按几何推断。
  const geometricallyDangling = {
    id: 12,
    positions: [
      [6, 0, 4],
      [6, 0, 3.999],
    ],
    stiffness: validStiffness,
  }
  installDerivedWarnings([])
  assert.deepEqual(danglingEndpointWarnings(sampleDocument(), geometricallyDangling), [])
  installDerivedWarnings(undefined)
  assert.deepEqual(danglingEndpointWarnings(sampleDocument(), geometricallyDangling), [])
})

test('悬空端点：畸形快照 / 畸形 Link 不抛异常（只返回空清单）', () => {
  for (const warnings of [undefined, null, {}, 'x', [null], [{}], [{ code: 'link-dangling-endpoint' }]]) {
    installDerivedWarnings(warnings)
    assert.doesNotThrow(() =>
      danglingEndpointWarnings(sampleDocument(), {
        id: 12,
        positions: [[0, 0, Number.NaN], [0, 0, 0]],
      }),
    )
    assert.deepEqual(danglingEndpointWarnings(null, null), [])
  }
  installDerivedWarnings(undefined)
})

test('客户端不再包含悬空判定规则：没有构件/支座结点集合，也不读文档几何', () => {
  const source = readFileSync(new URL('./link.js', import.meta.url), 'utf8')
  // 旧实现的两个辅助函数是"按几何重算"的核心，必须整体消失。
  assert.doesNotMatch(source, /memberNodeKeys|supportedNodeKeys/)
  const start = source.indexOf('export function danglingEndpointWarnings')
  assert.ok(start >= 0, 'link.js 必须仍导出 danglingEndpointWarnings（视口调用点）')
  const body = source.slice(start)
  // 函数体只允许读服务端清单（derivedWarnings），不得触碰文档的 members/supports/links。
  assert.doesNotMatch(body, /\.members\b|\.supports\b|\.links\b/)
  assert.doesNotMatch(body, /linkNodeKey|linkPositions/)
  assert.match(body, /derivedWarnings/)
})



test('linkSpringPolyline：保留两端锚点，中段是偏离轴线的弹簧（与框架直线区分）', () => {
  const from = [0, 0, 0]
  const to = [6, 0, 0]
  const points = linkSpringPolyline(from, to)
  assert.ok(points.length > 10, '弹簧折线需要足够取样点')
  assert.deepEqual(points[0], from, '起点必须是端点 1')
  assert.deepEqual(points.at(-1), to, '终点必须是端点 2')
  // 中点附近应当偏离 x 轴（弹簧半径），而不是一根直线。
  const middle = points[Math.floor(points.length / 2)]
  assert.ok(Math.hypot(middle[1], middle[2]) > 0.01, '中段偏离轴线')
  for (const point of points) {
    assert.equal(point.length, 3)
    for (const value of point) assert.equal(Number.isFinite(value), true)
  }
  // 轴线方向仍单调前进：弹簧只在 y/z 上绕。
  for (let index = 1; index < points.length; index += 1) {
    assert.ok(points[index][0] >= points[index - 1][0] - 1e-9)
  }
})

test('linkSpringPolyline：零长度 / 坏坐标返回空数组，不抛异常', () => {
  assert.deepEqual(linkSpringPolyline([0, 0, 0], [0, 0, 0]), [])
  assert.deepEqual(linkSpringPolyline(null, [1, 0, 0]), [])
  assert.deepEqual(linkSpringPolyline([0, 0, 0], [1, Number.NaN, 0]), [])
})
