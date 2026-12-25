/**
 * 钢结构验算流程图（P337）的单测：完整分支、实际路径、跳过/未走原因、
 * 条件与条文、无控制项空态。
 */
import assert from 'node:assert/strict'
import { test } from 'node:test'

import { buildSteelVerificationFlow, steelCheckCondition } from './flow.ts'
import type { ResolvedMemberDesign, SteelMemberResult } from './types.ts'

const DESIGN = {
  memberId: 1,
  Kx: 1,
  Ky: 1,
  Kz: 1,
  Lx: 4,
  Ly: 4,
  Lz: 4,
  Cb: 1,
  Cm: null,
  betaMx: null,
  betaMy: null,
  betaT: null,
  sectionClass: 'S1',
  stabilityCurveX: 'b',
  stabilityCurveY: 'c',
  designSection: null,
  seismicGrade: '二级',
  dcLimit: 1,
  sources: {},
  fields: [],
} as unknown as ResolvedMemberDesign

const CHECK_STRENGTH = {
  id: 'gb50017-2017.8.1.1-1',
  label: '拉弯/压弯截面强度',
  provision: 'GB 50017-2017 8.1.1-1',
  mandatory: [],
  status: 'pass' as const,
  dc: 0.42,
  demand: 100,
  capacity: 238,
  inputs: {},
}
const CHECK_STABILITY = {
  id: 'gb50017-2017.8.2.5-2',
  label: '双向压弯整体稳定（平面外）',
  provision: 'GB 50017-2017 8.2.5-2',
  mandatory: [],
  status: 'fail' as const,
  dc: 1.12,
  demand: 300,
  capacity: 268,
  inputs: {},
}
const CHECK_SKIPPED = {
  id: 'gb50017-2017.7.3.1',
  label: '轴压局部稳定（构造）',
  provision: 'GB 50017-2017 7.3.1',
  mandatory: [],
  status: 'skipped' as const,
  dc: null,
  inputs: {},
  reason: '缺少板件宽厚比数据。',
}

function memberOf(): SteelMemberResult {
  return {
    memberId: 1,
    name: '柱-1',
    sectionLabel: 'H400×300×10×16',
    grade: 'Q355',
    sectionClass: 'S1',
    fy: 3.55e8,
    f: 3.05e8,
    A: 0.012,
    Wx: 0.002,
    Wy: 0.0008,
    ix: 0.1,
    iy: 0.06,
    length: 4,
    lambdaX: 40,
    lambdaY: 66,
    l0x: 4,
    l0y: 4,
    curveX: 'b',
    curveY: 'c',
    governing: {
      memberId: 1,
      station: 2,
      ratio: 0.5,
      combination: '基本组合',
      checkId: 'gb50017-2017.8.2.5-2',
      checkLabel: '双向压弯整体稳定（平面外）',
      provision: 'GB 50017-2017 8.2.5-2',
      dc: 1.12,
      demand: { value: 300 },
      capacity: { value: 268 },
      seismic: false,
      gammaRE: 1,
    },
    stations: [
      {
        station: 0,
        ratio: 0,
        combinations: [
          {
            combination: '基本组合',
            seismic: false,
            gammaRE: 1,
            N: -100,
            Mx: 50,
            My: 10,
            Vy: 5,
            Vz: 2,
            T: 0.5,
            checks: [CHECK_STRENGTH, CHECK_STABILITY, CHECK_SKIPPED],
            dc: 1.12,
            governingCheckId: CHECK_STABILITY.id,
          },
        ],
      },
      {
        station: 2,
        ratio: 0.5,
        combinations: [
          {
            combination: '基本组合',
            seismic: false,
            gammaRE: 1,
            N: -120,
            Mx: 60,
            My: 12,
            Vy: 6,
            Vz: 3,
            T: 0.6,
            checks: [CHECK_STRENGTH, CHECK_STABILITY, CHECK_SKIPPED],
            dc: 1.12,
            governingCheckId: CHECK_STABILITY.id,
          },
        ],
      },
    ],
    warnings: [],
  } as unknown as SteelMemberResult
}

test('流程图：完整节点（含跳过）+ 实际路径高亮 + 条件/条文', () => {
  const flow = buildSteelVerificationFlow(memberOf(), DESIGN, 4)
  const ids = flow.nodes.map((node) => node.id)
  assert.ok(ids.includes('input'))
  assert.ok(ids.includes('forces'))
  assert.ok(ids.includes('classification'))
  assert.ok(ids.includes(`check:${CHECK_STRENGTH.id}`))
  assert.ok(ids.includes(`check:${CHECK_STABILITY.id}`))
  assert.ok(ids.includes(`check:${CHECK_SKIPPED.id}`))
  assert.ok(ids.includes('control'))
  assert.ok(ids.includes('conclusion'))
  // 实际路径：通过/失败判据 + 输入/内力/分类/控制/结论；跳过不在 path。
  assert.deepEqual(flow.path, [
    'input',
    'forces',
    'classification',
    `check:${CHECK_STRENGTH.id}`,
    `check:${CHECK_STABILITY.id}`,
    'control',
    'conclusion',
  ])
  const skipped = flow.nodes.find((node) => node.id === `check:${CHECK_SKIPPED.id}`)
  assert.equal(skipped?.active, false)
  assert.equal(skipped?.status, 'skipped')
  assert.match(skipped?.reason ?? '', /宽厚比/)
  // 每条判据都有条件与条文。
  for (const node of flow.nodes.filter((entry) => entry.kind === 'check')) {
    assert.ok((node.condition ?? '').length > 0, `${node.id} 缺条件`)
    assert.ok((node.provision ?? '').length > 0, `${node.id} 缺条文`)
  }
  // 失败项与控制/结论状态一致。
  assert.equal(flow.nodes.find((node) => node.id === 'control')?.status, 'fail')
  assert.equal(flow.nodes.find((node) => node.id === 'conclusion')?.status, 'fail')
  assert.equal(flow.forces?.T, 0.6)
  // 边：每一条判据都有 role/forces → check → control 的完整分支。
  assert.equal(flow.edges.filter((edge) => edge.to.startsWith('check:')).length, 3)
  assert.equal(flow.edges.filter((edge) => edge.from.startsWith('check:')).length, 3)
  assert.ok(flow.edges.some((edge) => edge.from === 'control' && edge.to === 'conclusion' && edge.active))
})

test('流程图：没有控制项时明确无法判定，不编造路径', () => {
  const member = memberOf()
  ;(member as unknown as { governing: null }).governing = null
  const flow = buildSteelVerificationFlow(member, DESIGN, 4)
  assert.equal(flow.path.includes('control'), false)
  assert.equal(flow.path.includes('conclusion'), false)
  assert.equal(flow.nodes.find((node) => node.id === 'control')?.active, false)
  assert.equal(flow.nodes.find((node) => node.id === 'conclusion')?.status, null)
  assert.match(flow.nodes.find((node) => node.id === 'conclusion')?.summary ?? '', /无法给出结论|无法判定/)
})

test('判据条件：稳定/强度/宽厚比/长细比各有明确阈值或公式', () => {
  assert.match(steelCheckCondition(CHECK_STRENGTH), /≤ f/)
  assert.match(steelCheckCondition(CHECK_STABILITY), /≤ f/)
  assert.match(
    steelCheckCondition({ id: 'x', label: '宽厚比', provision: 'p', status: 'pass', dc: 0.2 }),
    /b\/t/,
  )
  assert.match(
    steelCheckCondition({ id: 'y', label: '长细比', provision: 'p', status: 'pass', dc: 0.2 }),
    /λ/,
  )
})

test('B-14 审计：轴心角色 auto S5 不把截面分类闸门标成 skipped（仍走 7.x）', () => {
  const base = memberOf()
  const axialCheck = {
    id: 'gb50017-2017.7.2.1',
    label: '轴心受压构件整体稳定',
    provision: 'GB 50017-2017 7.2.1',
    mandatory: [],
    status: 'pass' as const,
    dc: 0.3,
    demand: 100,
    capacity: 300,
    inputs: {},
  }
  const member = {
    ...base,
    role: 'chord',
    sectionClass: 'S5',
    governing: {
      ...base.governing,
      checkId: axialCheck.id,
      checkLabel: axialCheck.label,
      provision: axialCheck.provision,
      dc: axialCheck.dc,
    },
    stations: [
      {
        station: 0,
        ratio: 0,
        combinations: [
          {
            combination: '基本组合',
            seismic: false,
            gammaRE: 1,
            N: -100,
            Mx: 0,
            My: 0,
            Vy: 0,
            Vz: 0,
            T: 0,
            checks: [axialCheck],
            dc: 0.3,
            governingCheckId: axialCheck.id,
          },
        ],
      },
    ],
  } as unknown as SteelMemberResult
  const flow = buildSteelVerificationFlow(member, DESIGN, 4)
  const classification = flow.nodes.find((node) => node.id === 'classification')
  assert.equal(classification?.status, 'pass', '轴心 auto S5 不应被标成 skipped')
  assert.match(classification?.summary ?? '', /S5.*第 7 章/)
  assert.equal(classification?.reason, null)
  assert.ok(
    flow.nodes.some((node) => node.id === `check:${axialCheck.id}`),
    '7.x 判据节点仍应出现',
  )
})

test('B-14 审计：显著弯矩的 S5 站仍把截面分类闸门标成 skipped（8.4.x 处理）', () => {
  const base = memberOf()
  const s5Check = {
    id: 'gb50017-2017.8.4.1',
    label: '截面分类 S5',
    provision: 'GB 50017-2017 8.4.1 / 8.4.2',
    mandatory: [],
    status: 'skipped' as const,
    dc: null,
    inputs: {},
    reason: '截面宽厚比达到 S5：首版显式跳过。',
  }
  const member = {
    ...base,
    role: 'brace',
    sectionClass: 'S5',
    governing: null,
    stations: [
      {
        station: 0,
        ratio: 0,
        combinations: [
          {
            combination: '基本组合',
            seismic: false,
            gammaRE: 1,
            N: -100,
            Mx: 50,
            My: 0,
            Vy: 0,
            Vz: 0,
            T: 0,
            checks: [s5Check],
            dc: null,
            governingCheckId: null,
          },
        ],
      },
    ],
  } as unknown as SteelMemberResult
  const flow = buildSteelVerificationFlow(member, DESIGN, 4)
  const classification = flow.nodes.find((node) => node.id === 'classification')
  assert.equal(classification?.status, 'skipped')
  assert.match(classification?.reason ?? '', /8\.4\.2/)
  assert.ok(flow.nodes.some((node) => node.id === `check:${s5Check.id}`))
})

test('B-14 审计：同一构件同时出现 7.2.1 与 8.4.1 时分类闸门 skipped，子节点状态不丢', () => {
  const base = memberOf()
  const axialCheck = {
    id: 'gb50017-2017.7.2.1',
    label: '轴心受压构件整体稳定',
    provision: 'GB 50017-2017 7.2.1',
    mandatory: [],
    status: 'pass' as const,
    dc: 0.3,
    demand: 100,
    capacity: 300,
    inputs: {},
  }
  const s5Check = {
    id: 'gb50017-2017.8.4.1',
    label: '截面分类 S5',
    provision: 'GB 50017-2017 8.4.1 / 8.4.2',
    mandatory: [],
    status: 'skipped' as const,
    dc: null,
    inputs: {},
    reason: '轴心角色在带显著弯矩的站达到 S5：首版显式跳过。',
  }
  const member = {
    ...base,
    role: 'chord',
    sectionClass: 'S5',
    governing: {
      ...base.governing,
      station: 0,
      checkId: axialCheck.id,
      checkLabel: axialCheck.label,
      provision: axialCheck.provision,
      dc: axialCheck.dc,
    },
    stations: [
      {
        station: 0,
        ratio: 0,
        combinations: [
          {
            combination: '基本组合',
            seismic: false,
            gammaRE: 1,
            N: -100,
            Mx: 50,
            My: 0,
            Vy: 0,
            Vz: 0,
            T: 0,
            checks: [axialCheck, s5Check],
            dc: 0.3,
            governingCheckId: axialCheck.id,
          },
        ],
      },
    ],
  } as unknown as SteelMemberResult
  const flow = buildSteelVerificationFlow(member, DESIGN, 4)
  const classification = flow.nodes.find((node) => node.id === 'classification')
  assert.equal(classification?.status, 'skipped', '混合 S5 应显示 skipped（按出现 8.4.1 判断）')
  assert.match(classification?.reason ?? '', /部分站|显著弯矩|8\.4\.2/)
  const axialNode = flow.nodes.find((node) => node.id === `check:${axialCheck.id}`)
  const s5Node = flow.nodes.find((node) => node.id === `check:${s5Check.id}`)
  assert.equal(axialNode?.status, 'pass', '7.x 子节点保留真实通过状态')
  assert.equal(s5Node?.status, 'skipped', '8.4.1 子节点保留真实跳过状态')
  assert.equal(classification?.active, true, '控制站有实际执行的 7.x 判据时，分类闸门应保持 active 连通路径')
  assert.ok(flow.path.includes('classification'))
})

test('ADR-0079 A-27：不同站同一判据先 pass 后 fail 时，控制节点必须取控制站的 fail 状态', () => {
  const base = memberOf()
  const passStrength = { ...CHECK_STRENGTH, status: 'pass' as const, dc: 0.4 }
  const failStrength = { ...CHECK_STRENGTH, status: 'fail' as const, dc: 1.25 }
  const member = {
    ...base,
    governing: {
      ...base.governing,
      station: 3,
      ratio: 0.5,
      combination: '基本组合',
      checkId: failStrength.id,
      checkLabel: failStrength.label,
      provision: failStrength.provision,
      status: 'fail' as const,
      dc: 1.25,
    },
    stations: [
      {
        station: 0,
        ratio: 0,
        combinations: [
          {
            combination: '基本组合',
            seismic: false,
            gammaRE: 1,
            N: -10,
            Mx: 10,
            My: 0,
            Vy: 0,
            Vz: 0,
            T: 0,
            checks: [passStrength],
            dc: 0.4,
            governingCheckId: passStrength.id,
          },
        ],
      },
      {
        station: 3,
        ratio: 0.5,
        combinations: [
          {
            combination: '基本组合',
            seismic: false,
            gammaRE: 1,
            N: -10,
            Mx: 200,
            My: 0,
            Vy: 0,
            Vz: 0,
            T: 0,
            checks: [failStrength],
            dc: 1.25,
            governingCheckId: failStrength.id,
          },
        ],
      },
    ],
  } as unknown as SteelMemberResult
  const flow = buildSteelVerificationFlow(member, DESIGN, 4)
  assert.equal(flow.nodes.find((node) => node.id === 'control')?.status, 'fail')
  assert.equal(flow.nodes.find((node) => node.id === 'conclusion')?.status, 'fail')
})
