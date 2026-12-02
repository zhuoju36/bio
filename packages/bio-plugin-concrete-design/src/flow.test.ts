/**
 * 混凝土验算流程图（P337）的单测：梁分支完整、柱分支不适用灰显、实际路径、
 * 跳过原因、条件/条文、无控制项空态。
 */
import assert from 'node:assert/strict'
import { test } from 'node:test'

import { buildConcreteVerificationFlow, concreteCheckCategory } from './flow.ts'
import type { ConcreteMemberResult, ResolvedMemberDesign } from './types.ts'

const DESIGN = {
  memberId: 1,
  b: 0.3,
  h: 0.6,
  asMm: 40,
  coverMm: 25,
  concreteGrade: 'C30',
  longitudinalGrade: 'HRB400',
  stirrupGrade: 'HPB300',
  seismicGrade: '二级',
  dcLimit: 1,
  sources: {},
  fields: [],
} as unknown as ResolvedMemberDesign

const CHECK_FLEXURE = {
  id: 'gb50010-2010.6.2.10',
  label: '矩形梁正截面受弯',
  provision: 'GB 50010-2010 6.2.10',
  mandatory: [],
  status: 'pass' as const,
  dc: 0.31,
  demand: 120,
  capacity: 387,
  unit: 'kN·m',
  inputs: {},
}
const CHECK_SHEAR = {
  id: 'gb50010-2010.6.3.4-shear',
  label: '矩形梁斜截面受剪',
  provision: 'GB 50010-2010 6.3.4-2',
  mandatory: [],
  status: 'fail' as const,
  dc: 1.08,
  demand: 210,
  capacity: 194,
  unit: 'kN',
  inputs: {},
}
const CHECK_SKIPPED = {
  id: 'concrete.stirrup-min',
  label: '箍筋最小配筋率',
  provision: 'GB 50010-2010 9.2.9',
  mandatory: [],
  status: 'skipped' as const,
  dc: null,
  inputs: {},
  reason: '缺少箍筋直径/间距数据。',
}

function memberOf(): ConcreteMemberResult {
  return {
    memberId: 1,
    name: '梁-1',
    role: 'beam',
    points: [
      [0, 0, 0],
      [6, 0, 0],
    ],
    sectionLabel: '矩形 300×600',
    b: 0.3,
    h: 0.6,
    h0: 0.56,
    asMm: 40,
    coverMm: 25,
    concreteGrade: 'C30',
    fc: 1.43e7,
    ft: 1.43e6,
    longitudinalGrade: 'HRB400',
    fy: 3.6e8,
    stirrupGrade: 'HPB300',
    fyv: 2.7e8,
    seismicGrade: '二级',
    rhoMin: 0.2,
    rhoMax: 2.5,
    longitudinalBars: null,
    stirrups: null,
    governing: {
      memberId: 1,
      station: 3,
      ratio: 0.5,
      combination: '基本组合',
      checkId: 'gb50010-2010.6.3.4-shear',
      checkLabel: '矩形梁斜截面受剪',
      provision: 'GB 50010-2010 6.3.4-2',
      dc: 1.08,
      demand: { value: 210 },
      capacity: { value: 194 },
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
            N: 0,
            Mx: 120,
            My: 0,
            Vy: 100,
            Vz: 0,
            asRequired: 900,
            asRequiredTotal: 900,
            asvRequired: 0.4,
            rho: 0.8,
            checks: [CHECK_FLEXURE, CHECK_SHEAR, CHECK_SKIPPED],
            dc: 1.08,
            governingCheckId: CHECK_SHEAR.id,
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
            N: 0,
            Mx: 140,
            My: 0,
            Vy: 110,
            Vz: 0,
            asRequired: 980,
            asRequiredTotal: 980,
            asvRequired: 0.5,
            rho: 0.9,
            checks: [CHECK_FLEXURE, CHECK_SHEAR, CHECK_SKIPPED],
            dc: 1.08,
            governingCheckId: CHECK_SHEAR.id,
          },
        ],
      },
    ],
    warnings: [],
  } as unknown as ConcreteMemberResult
}

test('流程图：梁分支完整（含柱分支灰显）+ 实际路径 + 跳过原因', () => {
  const flow = buildConcreteVerificationFlow(memberOf(), DESIGN)
  const byId = new Map(flow.nodes.map((node) => [node.id, node]))
  assert.ok(byId.has('input'))
  assert.ok(byId.has('forces'))
  assert.ok(byId.has('role'))
  assert.ok(byId.has(`check:${CHECK_FLEXURE.id}`))
  assert.ok(byId.has(`check:${CHECK_SHEAR.id}`))
  assert.ok(byId.has(`check:${CHECK_SKIPPED.id}`))
  // 梁不属于柱的偏压/轴压比/体积配箍率分支 → 仍画出、灰显、带原因。
  const notApplicable = flow.nodes.filter((node) => node.status === 'not-applicable')
  assert.ok(notApplicable.length >= 3)
  for (const node of notApplicable) {
    assert.equal(node.active, false)
    assert.match(node.reason ?? '', /梁|柱/)
    assert.ok((node.condition ?? '').length > 0)
    assert.ok((node.provision ?? '').length > 0)
  }
  // 实际路径包含通过的受弯与失败的受剪，但不含跳过/不适用。
  assert.deepEqual(flow.path, [
    'input',
    'forces',
    'role',
    `check:${CHECK_FLEXURE.id}`,
    `check:${CHECK_SHEAR.id}`,
    'control',
    'conclusion',
  ])
  const skipped = byId.get(`check:${CHECK_SKIPPED.id}`)
  assert.equal(skipped?.status, 'skipped')
  assert.equal(skipped?.active, false)
  assert.match(skipped?.reason ?? '', /箍筋/)
  // 失败项与控制/结论突出。
  assert.equal(byId.get('control')?.status, 'fail')
  assert.equal(byId.get('conclusion')?.status, 'fail')
  assert.match(byId.get('conclusion')?.label ?? '', /不通过/)
  assert.equal(flow.forces?.Mx, 140)
  // 每个节点都有判定条件（输入/内力/结论除外）或条文。
  for (const node of flow.nodes.filter((entry) => entry.kind === 'check')) {
    assert.ok((node.condition ?? '').length > 0, `${node.id} 缺条件`)
    assert.ok((node.provision ?? '').length > 0, `${node.id} 缺条文`)
  }
})

test('流程图：柱分支下梁判据灰显；没有控制项时无法判定', () => {
  const member = memberOf()
  ;(member as unknown as { role: 'column' }).role = 'column'
  ;(member as unknown as { governing: null }).governing = null
  const flow = buildConcreteVerificationFlow(member, DESIGN)
  assert.ok(flow.nodes.some((node) => node.status === 'not-applicable'))
  assert.equal(flow.path.includes('control'), false)
  assert.equal(flow.path.includes('conclusion'), false)
  assert.match(flow.nodes.find((node) => node.id === 'conclusion')?.summary ?? '', /无法给出结论|无法判定/)
})

test('判据类别：受弯/偏压/受剪/轴压比/配筋构造可区分', () => {
  assert.equal(concreteCheckCategory(CHECK_FLEXURE), 'flexure')
  assert.equal(concreteCheckCategory(CHECK_SHEAR), 'shear')
  assert.equal(
    concreteCheckCategory({ id: 'gb50011-2010.6.3.6-axial', label: '柱轴压比', provision: 'p', status: 'pass', dc: 0.5 }),
    'axial-ratio',
  )
  assert.equal(
    concreteCheckCategory({ id: 'gb50010-2010.6.2.17', label: '矩形柱对称配筋偏心受压', provision: 'p', status: 'pass', dc: 0.5 }),
    'compression',
  )
})
