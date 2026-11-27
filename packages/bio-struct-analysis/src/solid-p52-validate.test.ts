/**
 * P5.2 IR 校验（ADR-0040）：实体面压力、刚性连接（MPC）与 hex8-tl 路径门禁。
 *
 * IR 是求解器的权威输入、可以手写绕过派生：这些门禁必须在 `validateAnalysisModel`
 * 里按运行时数据再判一次，并给出点名单元 / 结点与替代方案。
 */
import assert from 'node:assert/strict'
import { test } from 'node:test'

import {
  FRAME3D_ELEMENT_TYPE,
  HEX8_ELEMENT_TYPE,
  HEX8_TL_ELEMENT_TYPE,
  TET4_ELEMENT_TYPE,
  ElementTypeRegistry,
} from './element-types.ts'
import type { AnalysisCase, AnalysisElement, AnalysisModel } from './model.ts'
import { validateAnalysisModel } from './validate.ts'

const CUBE: AnalysisModel['nodes'] = [
  { id: 1, coords: [0, 0, 0] },
  { id: 2, coords: [1, 0, 0] },
  { id: 3, coords: [1, 1, 0] },
  { id: 4, coords: [0, 1, 0] },
  { id: 5, coords: [0, 0, 1] },
  { id: 6, coords: [1, 0, 1] },
  { id: 7, coords: [1, 1, 1] },
  { id: 8, coords: [0, 1, 1] },
]

function registry(): ElementTypeRegistry {
  const types = new ElementTypeRegistry()
  types.register(HEX8_ELEMENT_TYPE)
  types.register(HEX8_TL_ELEMENT_TYPE)
  types.register(TET4_ELEMENT_TYPE)
  types.register(FRAME3D_ELEMENT_TYPE)
  return types
}

function linearCase(patch: Partial<AnalysisCase> = {}): AnalysisCase {
  return {
    name: '恒载',
    type: 'linear-static',
    spec: { type: 'linear-static' },
    ...patch,
  } as AnalysisCase
}

function hexModel(patch: {
  readonly cases?: readonly AnalysisCase[]
  readonly elementType?: string
  readonly mpcs?: AnalysisModel['mpcs']
} = {}): AnalysisModel {
  return {
    dofs: 6,
    nodes: CUBE,
    elements: [
      {
        id: 1,
        type: patch.elementType ?? HEX8_ELEMENT_TYPE.id,
        nodes: [1, 2, 3, 4, 5, 6, 7, 8],
        props: { E: 200e9, nu: 0.3 },
      },
    ],
    restraints: [{ node: 1, fixed: 0b111 }],
    cases: patch.cases ?? [linearCase()],
    ...(patch.mpcs === undefined ? {} : { mpcs: patch.mpcs }),
  }
}

function codes(model: AnalysisModel): readonly string[] {
  return validateAnalysisModel(model, registry()).issues.map((issue) => issue.code)
}

function messageOf(model: AnalysisModel, code: string): string {
  return validateAnalysisModel(model, registry()).issues.find((issue) => issue.code === code)?.message ?? ''
}

/* ─────────────── 面压力 ─────────────── */

test('P5.2 IR：面压力面号 / 面数按单元类型判（hex8 1–6、tet4 1–4）', () => {
  assert.equal(codes(hexModel({ cases: [linearCase({ facePressures: [{ element: 1, face: 6, q: 1e6 }] })] })).includes('face-pressure-face-invalid'), false)
  assert.ok(
    codes(hexModel({ cases: [linearCase({ facePressures: [{ element: 1, face: 7, q: 1e6 }] })] })).includes(
      'face-pressure-face-invalid',
    ),
  )
  const tet: AnalysisModel = {
    ...hexModel(),
    elements: [{ id: 1, type: TET4_ELEMENT_TYPE.id, nodes: [1, 2, 3, 5], props: { E: 200e9, nu: 0.3 } }],
    cases: [linearCase({ facePressures: [{ element: 1, face: 5, q: 1e5 }] })],
  }
  assert.ok(codes(tet).includes('face-pressure-face-invalid'))
})

test('P5.2 IR：面压力目标不是实体 / q 非有限 / q=0 都显式报错', () => {
  const frame: AnalysisModel = {
    dofs: 6,
    nodes: [
      { id: 1, coords: [0, 0, 0] },
      { id: 2, coords: [1, 0, 0] },
    ],
    elements: [
      {
        id: 1,
        type: FRAME3D_ELEMENT_TYPE.id,
        nodes: [1, 2],
        props: { E: 200e9, b: 0.3, h: 0.6, bDir: [0, 1, 0], hDir: [0, 0, 1] },
      },
    ],
    cases: [linearCase({ facePressures: [{ element: 1, face: 1, q: 1e5 }] })],
  }
  assert.ok(codes(frame).includes('face-pressure-element-unsupported'))
  assert.ok(
    codes(hexModel({ cases: [linearCase({ facePressures: [{ element: 1, face: 1, q: Number.NaN }] })] })).includes(
      'face-pressure-q-invalid',
    ),
  )
  assert.ok(
    codes(hexModel({ cases: [linearCase({ facePressures: [{ element: 1, face: 1, q: 0 }] })] })).includes(
      'face-pressure-empty',
    ),
  )
})

test('P5.2 IR：面压力只允许 linear / nonlinear-static / arc-length；模态显式拒绝', () => {
  const modal: AnalysisModel = hexModel({
    cases: [
      { name: '模态', type: 'modal', spec: { type: 'modal', numModes: 3 } } as unknown as AnalysisCase,
    ],
  })
  // 模态工况本身没有面压力 → 不报；给模态带上 facePressures 才报。
  assert.equal(codes(modal).includes('face-pressure-analysis-unsupported'), false)
  const modalWithPressure: AnalysisModel = {
    ...modal,
    cases: [
      {
        name: '模态',
        type: 'modal',
        spec: { type: 'modal', numModes: 3 },
        facePressures: [{ element: 1, face: 1, q: 1e5 }],
      } as unknown as AnalysisCase,
    ],
  }
  assert.ok(codes(modalWithPressure).includes('face-pressure-analysis-unsupported'))
  const nonlinear: AnalysisModel = hexModel({
    elementType: HEX8_TL_ELEMENT_TYPE.id,
    cases: [
      {
        name: '非线性',
        type: 'nonlinear-static',
        spec: {
          type: 'nonlinear-static',
          numSteps: 5,
          tolerance: 1e-8,
          maxIterations: 20,
          loadApplication: 'full',
        },
        facePressures: [{ element: 1, face: 2, q: 1e6 }],
      } as AnalysisCase,
    ],
  })
  assert.equal(codes(nonlinear).includes('face-pressure-analysis-unsupported'), false)
})

/* ─────────────── 刚性连接（MPC） ─────────────── */

test('P5.2 IR：MPC 形状 / 结点 / 自由度校验（不抛异常）', () => {
  assert.deepEqual(codes(hexModel({ mpcs: [{ master: 1, slave: 2, dofs: [0, 1, 2] }] })), [])
  assert.ok(
    codes(hexModel({ mpcs: [{ master: 1, slave: 1, dofs: [0] }] })).includes('mpc-self-constraint'),
  )
  assert.ok(
    codes(hexModel({ mpcs: [{ master: 1, slave: 99, dofs: [0] }] })).includes('mpc-node-missing'),
  )
  assert.ok(codes(hexModel({ mpcs: [{ master: 1, slave: 2, dofs: [] }] })).includes('mpc-dofs-invalid'))
  assert.ok(codes(hexModel({ mpcs: [{ master: 1, slave: 2, dofs: [0, 6] }] })).includes('mpc-dofs-invalid'))
  assert.ok(
    codes(hexModel({ mpcs: [{ master: 1, slave: 2, dofs: [0, 0] }] })).includes('mpc-dofs-invalid'),
  )
  // 同一从自由度两条 MPC → 内核 INVALID_MODEL，IR 先拦。
  assert.ok(
    codes(
      hexModel({
        mpcs: [
          { master: 1, slave: 2, dofs: [0, 1] },
          { master: 3, slave: 2, dofs: [1, 2] },
        ],
      }),
    ).includes('mpc-slave-dof-duplicate'),
  )
})

test('P5.2 IR：MPC 只在静力线性路径（非线性 / 弧长 / P-Δ / 施工阶段拒绝）', () => {
  for (const type of ['nonlinear-static', 'p-delta']) {
    const spec =
      type === 'nonlinear-static'
        ? {
            type: 'nonlinear-static',
            numSteps: 5,
            tolerance: 1e-8,
            maxIterations: 20,
            loadApplication: 'full',
            solution: 'standard',
          }
        : { type: 'nonlinear-static', numSteps: 5, tolerance: 1e-8, maxIterations: 20, loadApplication: 'full', solution: 'p-delta' }
    const model = hexModel({
      elementType: HEX8_TL_ELEMENT_TYPE.id,
      cases: [{ name: type, type: 'nonlinear-static', spec } as AnalysisCase],
      mpcs: [{ master: 1, slave: 2, dofs: [0, 1, 2] }],
    })
    // IR 校验按"模型里存在该路径"给警告式 error；适配层再按当前工况拒绝。
    assert.ok(
      codes(model).includes('mpc-analysis-unsupported'),
      `${type} 的 MPC 能力边界应被 IR 标记`,
    )
  }
})
