/**
 * P5.2 契约层单测（ADR-0040）：元素类型能力、面编号范围、实体温度能力、
 * 刚性连接掩码与锚点判定、IR 哈希覆盖。
 *
 * 这些判定都集中在 `element-types.ts` / `document.ts` / `model.ts`，派生、
 * IR 校验、适配层与 UI 共用同一份；这里逐条钉住"一处改、四处跟着变"的接口。
 */
import assert from 'node:assert/strict'
import { test } from 'node:test'

import {
  HEX8_ELEMENT_TYPE,
  HEX8_TL_ELEMENT_TYPE,
  TET4_ELEMENT_TYPE,
  isAnySolidElementType,
  isHex8TlElementType,
  isSolidElementType,
  solidFaceCountOf,
  solidTemperatureCapabilityOf,
  temperatureCapabilityOf,
} from './element-types.ts'
import {
  defaultRigidLinkDofs,
  memberAnchorKindAt,
  rigidLinkDofList,
  rigidLinkMaskOf,
  RIGID_LINK_DOFS_ALL,
  RIGID_LINK_DOFS_TRANSLATION,
} from './document.ts'
import type { DocumentMember, Point3 } from './document.ts'
import { hashAnalysisModel } from './solver.ts'
import type { AnalysisModel } from './model.ts'

test('P5.2 契约：hex8-tl 元素声明——8 结点 / E,ν / 面压力走独立 IR 字段', () => {
  assert.equal(HEX8_TL_ELEMENT_TYPE.id, 'hex8-tl')
  assert.equal(HEX8_TL_ELEMENT_TYPE.nodeCount, 8)
  assert.deepEqual([...(HEX8_TL_ELEMENT_TYPE.requiredProps ?? [])], ['E', 'nu'])
  // 面压力不是 ElementLoad 分量：声明 0 个分量，避免校验器按"应为 0 个"机械报错。
  assert.equal(HEX8_TL_ELEMENT_TYPE.loadComponents, 0)
  assert.deepEqual([...(HEX8_TL_ELEMENT_TYPE.supportedLoadComponents ?? [])], [])
})

test('P5.2 契约：实体判定——hex8-tl 不算"线性实体"，但算"任何实体"', () => {
  assert.equal(isSolidElementType('hex8-tl'), false, 'P5.1 的窄判断不能放行 hex8-tl')
  assert.equal(isHex8TlElementType('hex8-tl'), true)
  assert.equal(isAnySolidElementType('hex8-tl'), true)
  assert.equal(isAnySolidElementType('hex8'), true)
  assert.equal(isAnySolidElementType('tet4'), true)
  assert.equal(isAnySolidElementType('shell4'), false)
})

test('P5.2 契约：实体面数与温度能力（线性实体只均匀升温；hex8-tl 无温度）', () => {
  assert.equal(solidFaceCountOf(HEX8_ELEMENT_TYPE.id), 6)
  assert.equal(solidFaceCountOf(HEX8_TL_ELEMENT_TYPE.id), 6)
  assert.equal(solidFaceCountOf(TET4_ELEMENT_TYPE.id), 4)
  assert.equal(solidFaceCountOf('shell4'), undefined)

  assert.deepEqual(solidTemperatureCapabilityOf('hex8'), { uniform: true, gradient: false })
  assert.deepEqual(solidTemperatureCapabilityOf('tet4'), { uniform: true, gradient: false })
  assert.equal(solidTemperatureCapabilityOf('hex8-tl'), undefined)
  assert.deepEqual(temperatureCapabilityOf('hex8'), { uniform: true, gradient: false })
  assert.equal(temperatureCapabilityOf('hex8-tl'), undefined)
})

test('P5.2 契约：刚性连接掩码——默认 6 自由度 / 实体端默认 3 平动', () => {
  assert.equal(RIGID_LINK_DOFS_ALL, 0b111111)
  assert.equal(RIGID_LINK_DOFS_TRANSLATION, 0b111)
  assert.equal(defaultRigidLinkDofs(false), 63)
  assert.equal(defaultRigidLinkDofs(true), 7)

  assert.deepEqual(rigidLinkDofList(63), [0, 1, 2, 3, 4, 5])
  assert.deepEqual(rigidLinkDofList(7), [0, 1, 2])
  assert.deepEqual(rigidLinkDofList(0b100101), [0, 2, 5])
  // 非法掩码：0 / 负 / 越界位 / 非整数 / 非数 —— 一律 undefined（调用方报错）。
  for (const bad of [0, -1, 64, 128, 1.5, Number.NaN, '7', null, undefined]) {
    assert.equal(rigidLinkDofList(bad), undefined, `mask=${String(bad)} 应非法`)
  }
  assert.equal(rigidLinkMaskOf([0, 1, 2, 3, 4, 5]), 63)
  assert.equal(rigidLinkMaskOf([0, 2, 5]), 37)
  assert.throws(() => rigidLinkMaskOf([6]), /非法/)
  assert.throws(() => rigidLinkMaskOf([-1]), /非法/)
})

test('P5.2 契约：锚点类型判定——体块优先于框架/面（决定默认掩码）', () => {
  const cube: Point3[] = [
    [0, 0, 0],
    [1, 0, 0],
    [1, 1, 0],
    [0, 1, 0],
    [0, 0, 1],
    [1, 0, 1],
    [1, 1, 1],
    [0, 1, 1],
  ]
  const members = [
    { id: 1, kind: 'solid', points: [], vertices: cube },
    { id: 2, kind: 'frame', points: [[0, 0, 0], [6, 0, 0]] },
    {
      id: 3,
      kind: 'surface',
      points: [[0, 0, 0], [1, 1, 0]],
      corners: [[2, 0, 0], [3, 0, 0], [3, 1, 0], [2, 1, 0]],
    },
  ] as unknown as DocumentMember[]
  // 0,0,0 同时是体块顶点 / 框架端点 / 面角点：实体优先。
  assert.equal(memberAnchorKindAt([0, 0, 0], members), 'solid')
  assert.equal(memberAnchorKindAt([6, 0, 0], members), 'frame')
  assert.equal(memberAnchorKindAt([2, 0, 0], members), 'surface')
  // 体块顶点优先：同一个点也是框架端点 / 面角点时按 solid 处理（保守默认 3 平动）。
  assert.equal(memberAnchorKindAt([1, 1, 0], members), 'solid')
  assert.equal(memberAnchorKindAt([9, 9, 9], members), 'unknown')
})

/** 最小 IR：1 个 hex8 元素 + 一条线性静力工况。 */
function irModel(patch: Partial<AnalysisModel> = {}): AnalysisModel {
  return {
    dofs: 6,
    nodes: [
      { id: 1, coords: [0, 0, 0] },
      { id: 2, coords: [1, 0, 0] },
      { id: 3, coords: [1, 1, 0] },
      { id: 4, coords: [0, 1, 0] },
      { id: 5, coords: [0, 0, 1] },
      { id: 6, coords: [1, 0, 1] },
      { id: 7, coords: [1, 1, 1] },
      { id: 8, coords: [0, 1, 1] },
    ],
    elements: [
      {
        id: 1,
        type: 'hex8',
        nodes: [1, 2, 3, 4, 5, 6, 7, 8],
        props: { E: 3e10, nu: 0.2 },
      },
    ],
    cases: [{ name: '恒载', type: 'linear-static', spec: { type: 'linear-static' } }],
    ...patch,
  } as AnalysisModel
}

test('P5.2 契约：inputHash 覆盖面压力与 MPC（改一个面号 / 自由度必须换哈希）', () => {
  const base = irModel()
  const faceA = irModel({
    cases: [
      {
        name: '恒载',
        type: 'linear-static',
        spec: { type: 'linear-static' },
        facePressures: [{ element: 1, face: 6, q: 1e6 }],
      },
    ],
  })
  const faceB = irModel({
    cases: [
      {
        name: '恒载',
        type: 'linear-static',
        spec: { type: 'linear-static' },
        facePressures: [{ element: 1, face: 5, q: 1e6 }],
      },
    ],
  })
  const faceQ = irModel({
    cases: [
      {
        name: '恒载',
        type: 'linear-static',
        spec: { type: 'linear-static' },
        facePressures: [{ element: 1, face: 6, q: 2e6 }],
      },
    ],
  })
  const hashes = new Set([
    hashAnalysisModel(base),
    hashAnalysisModel(faceA),
    hashAnalysisModel(faceB),
    hashAnalysisModel(faceQ),
  ])
  assert.equal(hashes.size, 4, '面压力存在 / 面号 / 集度都必须改变 inputHash')

  const mpcAll = irModel({
    mpcs: [{ master: 1, slave: 2, dofs: [0, 1, 2, 3, 4, 5] }],
  })
  const mpcTrans = irModel({
    mpcs: [{ master: 1, slave: 2, dofs: [0, 1, 2] }],
  })
  const mpcSwap = irModel({
    mpcs: [{ master: 2, slave: 1, dofs: [0, 1, 2, 3, 4, 5] }],
  })
  assert.equal(new Set([hashAnalysisModel(mpcAll), hashAnalysisModel(mpcTrans), hashAnalysisModel(mpcSwap)]).size, 3)
  assert.notEqual(hashAnalysisModel(base), hashAnalysisModel(mpcAll))
})
