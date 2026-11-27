/**
 * P5.2b **材料非线性实体 `hex8-j2`** 的 IR 校验（ADR-0049）。
 *
 * IR 是求解器的权威输入、可以手写，所以"hex8-j2 只能进非线性静力 / 弧长"、
 * "hex8_tl 与 hex8_j2 不能混用"、"requiredProps 含 fy"这些门禁必须在
 * `validateAnalysisModel` 里再判一次，而不是只靠派生。
 */
import assert from 'node:assert/strict'
import { test } from 'node:test'

import {
  HEX8_ELEMENT_TYPE,
  HEX8_J2_ELEMENT_TYPE,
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
  types.register(HEX8_J2_ELEMENT_TYPE)
  types.register(HEX8_TL_ELEMENT_TYPE)
  types.register(TET4_ELEMENT_TYPE)
  return types
}

function nonlinearCase(): AnalysisCase {
  return {
    name: '材料非线性',
    type: 'nonlinear-static',
    spec: {
      type: 'nonlinear-static',
      numSteps: 10,
      tolerance: 1e-8,
      maxIterations: 50,
      loadApplication: 'full',
      nonlinearity: 'material',
    },
    forces: [{ node: 7, dof: 2, value: -1000 }],
  } as unknown as AnalysisCase
}

function linearCase(): AnalysisCase {
  return {
    name: '恒载',
    type: 'linear-static',
    spec: { type: 'linear-static' },
    forces: [{ node: 7, dof: 2, value: -1000 }],
  } as unknown as AnalysisCase
}

function j2Model(patch: Partial<AnalysisModel> = {}): AnalysisModel {
  return {
    dofs: 6,
    nodes: CUBE,
    elements: [
      {
        id: 1,
        type: 'hex8-j2',
        nodes: [1, 2, 3, 4, 5, 6, 7, 8],
        props: { E: 200e9, nu: 0.3, fy: 235e6, hardening: 2e9, density: 7850 },
      },
    ],
    restraints: [{ node: 1, fixed: 0b111111 }],
    cases: [nonlinearCase()],
    ...patch,
  }
}

function codes(model: AnalysisModel): readonly string[] {
  return validateAnalysisModel(model, registry()).issues.map((issue) => issue.code)
}

function find(model: AnalysisModel, code: string) {
  return validateAnalysisModel(model, registry()).issues.find((issue) => issue.code === code)
}

test('IR J2：合法材料非线性 hex8-j2 模型不报问题', () => {
  assert.deepEqual(codes(j2Model()), [])
})

test('IR J2：requiredProps 含 fy（缺 fy 报 element-prop-missing）', () => {
  const model = j2Model({
    elements: [
      {
        id: 1,
        type: 'hex8-j2',
        nodes: [1, 2, 3, 4, 5, 6, 7, 8],
        props: { E: 200e9, nu: 0.3, hardening: 2e9 },
      },
    ],
  })
  const issue = find(model, 'element-prop-missing')
  assert.ok(issue)
  assert.match(issue.message, /fy/)
})

test('IR J2：进线性静力 → solid-j2-in-linear（点名内核无 solveStatic 入口）', () => {
  const issue = find(j2Model({ cases: [linearCase()] }), 'solid-j2-in-linear')
  assert.ok(issue)
  assert.match(issue.message, /非线性静力|弧长/)
  assert.match(issue.message, /hex8-j2/)
})

test('IR J2：进模态 → 显式拒绝（无模态状态量）', () => {
  const modal = {
    name: '模态',
    type: 'modal',
    spec: { type: 'modal', numModes: 3 },
    massSource: { kind: 'material' },
  } as unknown as AnalysisCase
  const issue = find(
    j2Model({ cases: [modal] }),
    'solid-geometric-element-analysis-unsupported',
  )
  assert.ok(issue)
  assert.match(issue.message, /hex8-j2/)
  assert.match(issue.message, /模态/)
})

test('IR J2：hex8-tl 与 hex8-j2 混用 → solid-tl-j2-mixed（几何 + 材料耦合未做）', () => {
  const model = j2Model({
    elements: [
      ...j2Model().elements,
      {
        id: 2,
        type: 'hex8-tl',
        nodes: [1, 2, 3, 4, 5, 6, 7, 8],
        props: { E: 200e9, nu: 0.3 },
      } satisfies AnalysisElement,
    ],
  })
  const issue = find(model, 'solid-tl-j2-mixed')
  assert.ok(issue)
  assert.match(issue.message, /几何 \+ 材料耦合|拆/)
})

test('IR J2：面压力 / 温度没有入口 → 显式拒绝（不静默忽略）', () => {
  const face = j2Model({
    cases: [
      {
        ...nonlinearCase(),
        facePressures: [{ element: 1, face: 6, q: 1e6 }],
      } as unknown as AnalysisCase,
    ],
  })
  assert.ok(codes(face).includes('face-pressure-element-unsupported'))
  const temperature = j2Model({
    cases: [
      {
        ...nonlinearCase(),
        temperatureLoads: [{ element: 1, dtUniform: 20, alpha: 1.2e-5 }],
      } as unknown as AnalysisCase,
    ],
  })
  assert.ok(codes(temperature).includes('solid-temperature-unsupported'))
})
