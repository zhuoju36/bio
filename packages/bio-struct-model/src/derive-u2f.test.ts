import assert from 'node:assert/strict'
import { test } from 'node:test'

import {
  CONVENTIONS,
  documentV8FromCoordinates,
  hashAnalysisModel,
} from '@building-in-one/bio-struct-analysis'
import type {
  ProjectDocumentV8,
  SurfaceLoad,
} from '@building-in-one/bio-struct-analysis'
import { deriveAnalysisModelV8 } from './derive.ts'
import { materialOf, rectFrameSection, rectSurfaceSection } from './test-support.ts'

const MAT = materialOf({
  id: 'mat-steel',
  name: 'Q355',
  kind: 'steel',
  E: 2.06e11,
  nu: 0.3,
  density: 7850,
})
const BEAM_SEC = rectFrameSection('sec-beam', '梁 200x400', MAT.id, 0.2, 0.4, 'steel')
const VIRTUAL_SEC = rectSurfaceSection('sec-u2f', '0.1mm导荷虚面', MAT.id, 0.0001, 'steel')

/**
 * 两根沿 X 的平行梁（y=0 与 y=4），按 `xs` 列线分段成 frame 构件；
 * 上面铺 `[0,8]×[0,4]` 的四角导荷面（每个四边形都跨 y=0..4 或按给定多边形自定义）。
 */
function makeModel(input: {
  readonly xs: readonly number[]
  readonly faces: readonly {
    readonly id: number
    readonly corners: readonly (readonly [number, number, number])[]
    readonly q: number
    readonly direction?: SurfaceLoad['direction']
    readonly method?: 'perimeter' | 'u2f'
    readonly target?: 'frames' | 'shell' | 'joints'
  }[]
  readonly extraSupports?: readonly { readonly member: number; readonly end: 'i' | 'j' }[]
}): ProjectDocumentV8 {
  const members: Record<string, unknown>[] = []
  let mid = 1
  for (const y of [0, 4]) {
    for (let k = 0; k < input.xs.length - 1; k += 1) {
      members.push({
        id: mid,
        kind: 'frame',
        sectionId: 'sec-beam',
        points: [
          [input.xs[k]!, y, 0],
          [input.xs[k + 1]!, y, 0],
        ],
      })
      mid += 1
    }
  }
  for (const face of input.faces) {
    members.push({
      id: face.id,
      kind: 'surface',
      sectionId: 'sec-u2f',
      surface: { behavior: 'none' },
      corners: face.corners,
      points: [face.corners[0]!, face.corners[2]!],
    })
  }
  // 支座：每条梁的最左段 i 端与最右段 j 端（固定平动 + 转动全固，保证静定/稳定可解）
  const supports: Record<string, unknown>[] = []
  const nSeg = input.xs.length - 1
  const supportEnds: readonly (readonly [number, 'i' | 'j'])[] = [
    [1, 'i'],
    [nSeg, 'j'],
    [nSeg + 1, 'i'],
    [2 * nSeg, 'j'],
  ]
  for (const [index, pair] of supportEnds.entries()) {
    supports.push({
      id: index + 1,
      target: { kind: 'member-end', member: pair[0], end: pair[1] },
      preset: 'fixed',
    })
  }

  const source = {
    guid: 'u2f-derive-test-guid',
    name: 'U2F 派生测试模型',
    units: 'SI',
    conventions: CONVENTIONS,
    specializations: [],
    codes: [],
    nextId: 1000,
    materials: [MAT],
    frameSections: [BEAM_SEC],
    surfaceSections: [VIRTUAL_SEC],
    solidSections: [],
    cableSections: [],
    groups: [],
    members,
    supports,
    patterns: [
      {
        id: 1,
        name: 'D',
        kind: 'dead',
        selfWeightMultiplier: 0,
        loads: input.faces.map((f) => ({
          kind: 'surface',
          member: f.id,
          direction: f.direction ?? 'gravity',
          q: f.q,
          transfer: {
            target: f.target ?? 'frames',
            ...((f.target ?? 'frames') === 'frames' ? { distribution: 'two-way' } : {}),
            ...(f.method !== undefined ? { method: f.method } : {}),
          },
        })),
      },
    ],
    loadCases: [
      {
        name: 'D',
        type: 'linear-static',
        loads: [{ pattern: 'D', factor: 1 }],
        spec: { type: 'linear-static' },
      },
    ],
    loadCombinations: [],
    analysisConfig: {
      discretization: {},
      assumptions: { rigidDiaphragm: false, planeSection: true, slabInplaneStiffness: false },
    },
  }
  return documentV8FromCoordinates(source as unknown as Parameters<typeof documentV8FromCoordinates>[0]).document
}

test('U2F 派生：全部角点落在梁节点上时按双对角线权重精确折算节点力，不切分梁、不产壳单元、不发导荷边覆盖错误', () => {
  // 4 个宽度不等的矩形面（非对称 x 分布），每条梁在 xs 处已有节点
  const xs = [0, 1.5, 4.5, 6.0, 8.0]
  const faces = [0, 1, 2, 3].map((k) => ({
    id: 101 + k,
    corners: [
      [xs[k]!, 0, 0],
      [xs[k + 1]!, 0, 0],
      [xs[k + 1]!, 4, 0],
      [xs[k]!, 4, 0],
    ] as const,
    q: 2500,
    method: 'u2f' as const,
  }))
  const doc = makeModel({ xs, faces })
  const derived = deriveAnalysisModelV8(doc)
  const model = derived.model

  // 1. 梁不被导荷折点切分：8 根 frame 段正好对应 8 个 frame3d 单元，且无壳单元
  assert.equal(model.elements.length, 8, `应只有 8 个梁单元，实际 ${model.elements.length}`)
  assert.ok(model.elements.every((e) => e.type === 'frame3d'), '只导荷虚面不应派生 shell4 刚度单元')
  assert.equal(model.nodes.length, 10, `应只有 10 个梁节点，实际 ${model.nodes.length}`)

  // 2. 面数汇总 warning
  assert.ok(derived.warnings.some((w) => w.code === 'u2f-load-equivalent'), '应输出 u2f-load-equivalent 汇总 warning')

  // 3. 节点力合力与形心位置严格守恒
  const caseD = (model.cases ?? []).find((c) => c.name === 'D')
  assert.ok(caseD !== undefined, '应有 D 工况派生结果')
  const forces = caseD.forces ?? []
  assert.ok(forces.length > 0, 'U2F 荷载应写入 IR case.forces')
  assert.ok(forces.every((f) => f.dof >= 0 && f.dof <= 2), '全部角点均承载时不应产生节点力偶 dof 3..5')

  const coordsByNode = new Map(model.nodes.map((n) => [n.id, n.coords]))
  const totalArea = 8 * 4 // 32 m²
  const q = 2500
  let fx = 0
  let fy = 0
  let fz = 0
  let mx = 0 // Σ y*Fz
  let my = 0 // Σ x*Fz
  for (const f of forces) {
    if (f.dof === 0) fx += f.value
    if (f.dof === 1) fy += f.value
    if (f.dof === 2) fz += f.value
    const c = coordsByNode.get(f.node)!
    if (f.dof === 2) {
      mx += c[1] * f.value
      my += c[0] * f.value
    }
  }
  assert.ok(Math.abs(fx) < 1e-6 && Math.abs(fy) < 1e-6, 'gravity 荷载水平分量应为 0')
  const expectedFz = -q * totalArea
  assert.ok(Math.abs(fz - expectedFz) / Math.abs(expectedFz) < 1e-12, `总竖向力应为 ${expectedFz}，实际 ${fz}`)
  // 均布面荷载整体形心 x_c = (∫ x dA)/A：x 向分段 [0,1.5,4.5,6,8]
  const areasX = [0, 1, 2, 3].map((k) => (xs[k + 1]! - xs[k]!) * 4)
  const xc = xs.slice(0, -1).reduce((acc, x0, k) => acc + areasX[k]! * (x0 + (xs[k + 1]! - x0) / 2), 0) / totalArea
  assert.ok(Math.abs(my - xc * expectedFz) < 1e-6, `Σ x·Fz 应等于形心矩 ${xc * expectedFz}，实际 ${my}`)
  assert.ok(Math.abs(mx - 2 * expectedFz) < 1e-6, `Σ y·Fz 应等于 y_c=2 处力矩 ${2 * expectedFz}，实际 ${mx}`)
})

test('U2F 派生：含无梁内部网格边的导荷网格 + 孤儿角点移轴力偶后，对原点的总力与总力矩仍严格守恒', () => {
  // 在两根 y=0、y=4 的梁之间铺 4×2 网格面，内部网格线 y=2 与 x=2,4,6 上没有任何梁：
  // (2,2,0)、(4,2,0)、(6,2,0) 是不挂在任何结构单元上的孤儿角点，必须移轴归并而不丢荷载！
  const xs = [0, 2, 4, 6, 8]
  const ys = [0, 2, 4]
  const faces: { id: number; corners: readonly (readonly [number, number, number])[]; q: number; method: 'u2f' }[] = []
  let fid = 200
  for (let r = 0; r < 2; r += 1) {
    for (let c = 0; c < 4; c += 1) {
      faces.push({
        id: fid++,
        corners: [
          [xs[c]!, ys[r]!, 0],
          [xs[c + 1]!, ys[r]!, 0],
          [xs[c + 1]!, ys[r + 1]!, 0],
          [xs[c]!, ys[r + 1]!, 0],
        ],
        q: 4000,
        method: 'u2f',
      })
    }
  }
  const doc = makeModel({ xs, faces })
  const derived = deriveAnalysisModelV8(doc)
  const model = derived.model
  assert.equal(model.nodes.length, 10, '内部孤儿角点（y=2）在剪枝后不应出现在模型节点表中')
  assert.equal(model.elements.length, 8, '梁不应被无梁内部网格边切分')

  const caseD = (model.cases ?? []).find((c) => c.name === 'D')
  assert.ok(caseD !== undefined, '应有 D 工况派生结果')
  const forces = caseD.forces ?? []
  const coordsByNode = new Map(model.nodes.map((n) => [n.id, n.coords]))
  let fx = 0
  let fy = 0
  let fz = 0
  let mx = 0
  let my = 0
  let mz = 0
  let hasMomentDof = false
  for (const f of forces) {
    const c = coordsByNode.get(f.node)!
    const r: readonly [number, number, number] = [c[0], c[1], c[2]]
    if (f.dof === 0) fx += f.value
    if (f.dof === 1) fy += f.value
    if (f.dof === 2) fz += f.value
    if (f.dof >= 3) hasMomentDof = true
    // 累加 r × F_vec：把 f 放到向量对应分量
    const vec: [number, number, number] = [0, 0, 0]
    vec[f.dof % 3] = f.value
    if (f.dof < 3) {
      mx += r[1] * vec[2]! - r[2]! * vec[1]!
      my += r[2]! * vec[0]! - r[0]! * vec[2]!
      mz += r[0]! * vec[1]! - r[1]! * vec[0]!
    } else {
      // 力偶直接加到对应力矩轴
      if (f.dof === 3) mx += f.value
      if (f.dof === 4) my += f.value
      if (f.dof === 5) mz += f.value
    }
  }
  assert.ok(hasMomentDof, '孤儿角点移轴应产生 dof 3..5 补偿力偶')
  const totalArea = 32
  const q = 4000
  const expectedFz = -q * totalArea
  assert.ok(Math.abs(fx) < 1e-6 && Math.abs(fy) < 1e-6)
  assert.ok(Math.abs(fz - expectedFz) < 1e-5, `孤儿归并后 ΣFz=${fz}，理论 ${expectedFz}`)
  // 面整体形心 (4, 2)：绕原点力矩 M_x = y_c*Fz，M_y = -x_c*Fz（F_z 为负）
  assert.ok(Math.abs(mx - 2 * expectedFz) < 1e-4, `ΣM_x 应为 ${2 * expectedFz}，实际 ${mx}`)
  assert.ok(Math.abs(my - (-4 * expectedFz)) < 1e-4, `ΣM_y 应为 ${-4 * expectedFz}，实际 ${my}`)
  assert.ok(Math.abs(mz) < 1e-6)
})

test('U2F 派生：method=perimeter 保持原行为不产 U2F 标记，method 切换反映在 IR 与哈希中且 u2f 哈希确定', () => {
  const faces = [
    {
      id: 301,
      corners: [
        [0, 0, 0],
        [4, 0, 0],
        [4, 4, 0],
        [0, 4, 0],
      ] as const,
      q: 1500,
      method: 'perimeter' as const,
    },
  ]
  const xs = [0, 4]
  const perimeterDoc = makeModel({ xs, faces })
  const perimeterDerived = deriveAnalysisModelV8(perimeterDoc)
  assert.ok(!perimeterDerived.warnings.some((w) => w.code === 'u2f-load-equivalent'))

  // 同一几何改成 u2f：节点等效导荷直接进 case.forces，不产梁分布荷载、不切分梁
  const u2fDoc = makeModel({ xs, faces: faces.map((f) => ({ ...f, method: 'u2f' as const })) })
  const derived = deriveAnalysisModelV8(u2fDoc)
  const uCase = (derived.model.cases ?? []).find((c) => c.name === 'D')
  assert.ok(uCase !== undefined)
  assert.ok((uCase.forces ?? []).length > 0, 'u2f 应写节点力')
  assert.equal(uCase.elementLoads?.length ?? 0, 0, 'u2f 不应产生梁分布荷载')
  assert.equal(derived.model.elements.length, 2, '两根 X 向梁各 1 个单元，不被侧边无梁影响')
  assert.ok(derived.warnings.some((w) => w.code === 'u2f-load-equivalent'))

  // transfer.method 改变传力方式（包边 vs 节点等效）→ IR 改变 → inputHash 随之改变；
  // 同一 u2f 文档重复派生 IR 与哈希完全一致（纯函数确定性）。
  const hashP = hashAnalysisModel(perimeterDerived.model)
  const hashU = hashAnalysisModel(derived.model)
  assert.notEqual(hashU, hashP, 'perimeter 与 u2f 的 IR 哈希必须不同')
  const derivedAgain = deriveAnalysisModelV8(u2fDoc)
  assert.equal(hashAnalysisModel(derivedAgain.model), hashU)
})

test('U2F 派生：method=u2f 配 target=shell 或全孤儿无锚点面时 fail-closed 抛错，绝不静默丢荷载', () => {
  const base = makeModel({
    xs: [0, 4],
    faces: [
      {
        id: 401,
        corners: [[0, 0, 0], [4, 0, 0], [4, 4, 0], [0, 4, 0]],
        q: 1000,
        method: 'u2f',
        target: 'shell',
      },
    ],
  })
  assert.throws(() => deriveAnalysisModelV8(base), /surface-load-transfer-invalid/)

  // 远离两根梁（y 在 10..14）的完全独立虚面：所有角点都不在结构节点上 → 全孤儿 u2f-no-anchor
  const orphanFace = makeModel({
    xs: [0, 4],
    faces: [
      {
        id: 402,
        corners: [[0, 10, 0], [4, 10, 0], [4, 14, 0], [0, 14, 0]],
        q: 1000,
        method: 'u2f',
      },
    ],
  })
  assert.throws(() => deriveAnalysisModelV8(orphanFace), /u2f-load-transfer-failed.*u2f-no-anchor/)
})
