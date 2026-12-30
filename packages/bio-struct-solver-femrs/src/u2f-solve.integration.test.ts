import assert from 'node:assert/strict'
import { existsSync } from 'node:fs'
import { resolve } from 'node:path'
import { test } from 'node:test'

import { CONVENTIONS, documentV8FromCoordinates } from '@building-in-one/bio-struct-analysis'
import type { ProjectDocumentV8 } from '@building-in-one/bio-struct-analysis'
import { deriveAnalysisModelV8 } from '@building-in-one/bio-struct-model'

import { createNodeLoader } from './node-loader.ts'
import { FemrsSolver } from './solver.ts'
import { materialOf, rectFrameSection, rectSurfaceSection, toLegacyResult } from './test-support.ts'

const ENV_MODULE = process.env['FEMRS_MODULE']
const ENV_MODULE_PATH =
  ENV_MODULE === undefined || ENV_MODULE === '' ? undefined : resolve(process.cwd(), ENV_MODULE)
if (ENV_MODULE_PATH !== undefined && !existsSync(ENV_MODULE_PATH)) {
  throw new Error(`FEMRS_MODULE 指向的 femrs 产物不存在: ${ENV_MODULE_PATH}`)
}
const CANDIDATES = [
  ...(ENV_MODULE_PATH === undefined ? [] : [ENV_MODULE_PATH]),
  '/home/zhuoju36/.bio/runtime/femrs-0.3.10/node_modules/@building-in-one/fem-wasm/femrs.js',
  resolve(process.cwd(), 'fem-rs/crates/fem-wasm/pkg/femrs.js'),
  resolve(process.cwd(), '../fem-rs/crates/fem-wasm/pkg/femrs.js'),
]
const FEMRS_PATH = CANDIDATES.find((candidate) => existsSync(candidate))
const SKIP =
  FEMRS_PATH === undefined
    ? '未找到 femrs WASM 产物（设 FEMRS_MODULE 指向 femrs 0.3.10）'
    : false

const E = 2.06e11
const MAT = materialOf({
  id: 'mat-steel-u2f',
  name: 'Q355',
  kind: 'steel',
  E,
  nu: 0.3,
  density: 7850,
})
const B = 0.15
const H = 0.3
const BEAM_SEC = rectFrameSection('sec-u2f-beam', '梁 150x300', MAT.id, B, H, 'steel')
const VIRTUAL_SEC = rectSurfaceSection('sec-u2f-virt', '0.1mm虚面', MAT.id, 0.0001, 'steel')

function buildU2fDoc(input: {
  readonly beamXs: readonly number[]
  readonly transverseXs?: readonly number[]
  readonly supportFixedMask?: number
  readonly facePolygons: readonly {
    readonly id: number
    readonly corners: readonly (readonly [number, number, number])[]
    readonly q: number
  }[]
}): ProjectDocumentV8 {
  const members: Record<string, unknown>[] = []
  let mid = 1
  for (const y of [0, 4]) {
    for (let k = 0; k < input.beamXs.length - 1; k += 1) {
      members.push({
        id: mid,
        kind: 'frame',
        sectionId: 'sec-u2f-beam',
        points: [
          [input.beamXs[k]!, y, 0],
          [input.beamXs[k + 1]!, y, 0],
        ],
      })
      mid += 1
    }
  }
  for (const face of input.facePolygons) {
    members.push({
      id: face.id,
      kind: 'surface',
      sectionId: 'sec-u2f-virt',
      surface: { behavior: 'none' },
      corners: face.corners,
      points: [face.corners[0]!, face.corners[2]!],
    })
  }
  for (const tx of input.transverseXs ?? []) {
    members.push({
      id: mid++,
      kind: 'frame',
      sectionId: 'sec-u2f-beam',
      points: [
        [tx, 0, 0],
        [tx, 2, 0],
      ],
    })
    members.push({
      id: mid++,
      kind: 'frame',
      sectionId: 'sec-u2f-beam',
      points: [
        [tx, 2, 0],
        [tx, 4, 0],
      ],
    })
  }
  const supportFixedMask = input.supportFixedMask ?? 0b001111
  const lastSeg = input.beamXs.length - 1
  const pinnedEnds: readonly (readonly [number, 'i' | 'j'])[] = [
    [1, 'i'],
    [lastSeg, 'j'],
    [lastSeg + 1, 'i'],
    [2 * lastSeg, 'j'],
  ]
  const supports = pinnedEnds.map(([member, end], idx) => ({
    id: idx + 1,
    target: { kind: 'member-end', member, end },
    preset: 'custom',
    fixed: supportFixedMask,
  }))

  const source = {
    guid: 'u2f-solve-integration-guid',
    name: 'U2F femrs 求解对拍模型',
    units: 'SI',
    conventions: CONVENTIONS,
    specializations: [],
    codes: [],
    nextId: 5000,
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
        loads: input.facePolygons.map((f) => ({
          kind: 'surface',
          member: f.id,
          direction: 'gravity',
          q: f.q,
          transfer: { target: 'frames', distribution: 'two-way', method: 'u2f' },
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

/** 简支梁跨内单个集中力 P（作用于距左支座 a 处）在 x 截面产生的向下挠度（欧拉-伯努利精确式）。 */
function ssPointDeflectionDown(x: number, a: number, P: number, L: number, EI: number): number {
  if (P === 0 || x <= 0 || x >= L) return 0
  if (x <= a) {
    const b = L - a
    return (P * b * x * (L * L - b * b - x * x)) / (6 * EI * L)
  }
  return ssPointDeflectionDown(L - x, L - a, P, L, EI)
}

test(
  'fem-rs 求解 U2F 导荷：非对称面压力网格的总反力与四个角支座分反力逐一对拍 < 1e-8，挠度符合简支梁手算',
  { skip: SKIP },
  async (t) => {
    const xs = [0, 0.8, 2.2, 4.1, 8.0]
    const widths = [0.8, 1.4, 1.9, 3.9] // 合计 8.0 m
    const qs = [1000, 1800, 3600, 5500] // 分区非均匀集度：形心显著偏离 x=4，R_A ≠ R_B
    const faces = [0, 1, 2, 3].map((k) => ({
      id: 101 + k,
      corners: [
        [xs[k]!, 0, 0],
        [xs[k + 1]!, 0, 0],
        [xs[k + 1]!, 4, 0],
        [xs[k]!, 4, 0],
      ] as const,
      q: qs[k]!,
    }))
    const doc = buildU2fDoc({ beamXs: xs, facePolygons: faces })
    const derived = deriveAnalysisModelV8(doc)
    const model = derived.model

    assert.equal(model.elements.length, 8)
    assert.ok(model.elements.every((e) => e.type === 'frame3d'), 'U2F 虚面不应产生壳单元刚度')

    const solver = new FemrsSolver({ load: createNodeLoader({ modulePath: FEMRS_PATH! }) })
    const legacy = toLegacyResult(await solver.solve(model))
    const result = legacy.cases['D']
    assert.ok(result !== undefined, '应有 D 工况求解结果')
    const { reactions, displacements } = result
    assert.ok(reactions !== undefined && displacements !== undefined)
    const dofs = model.dofs

    // 1. 全模型竖向反力平衡：Σ R_z = q * A_total（支座反力向上为正）
    let sumRz = 0
    model.nodes.forEach((node, index) => {
      sumRz += reactions[index * dofs + 2]!
    })
    const totalLoad = qs.reduce((acc, qk, k) => acc + qk * widths[k]! * 4, 0)
    assert.ok(
      Math.abs(sumRz - totalLoad) / totalLoad < 1e-8,
      `ΣR_z = ${sumRz}，理论 Σ q_k·A_k = ${totalLoad}`,
    )

    // 2. 每根简支梁上的角点力：矩形面板 k 四角各得 A_k/4 = w_k m²（双对角线平均），各乘本面板集度 q_k
    // 单根梁在各列 xs[j] 上的节点集中力：
    const Pj = [
      qs[0]! * widths[0]!,
      qs[0]! * widths[0]! + qs[1]! * widths[1]!,
      qs[1]! * widths[1]! + qs[2]! * widths[2]!,
      qs[2]! * widths[2]! + qs[3]! * widths[3]!,
      qs[3]! * widths[3]!,
    ]
    const L = 8.0
    const RA = Pj.reduce((acc, P, j) => acc + (P * (L - xs[j]!)) / L, 0)
    const RB = Pj.reduce((acc, P, j) => acc + (P * xs[j]!) / L, 0)
    assert.ok(Math.abs(RA - RB) > 2000, `测试几何应为非对称（R_A=${RA}, R_B=${RB}），保证检验位置敏感性`)

    const findNodeIndex = (tx: number, ty: number): number => {
      const idx = model.nodes.findIndex(
        (n) => Math.abs(n.coords[0] - tx) < 1e-6 && Math.abs(n.coords[1] - ty) < 1e-6,
      )
      assert.ok(idx >= 0, `未找到坐标 (${tx}, ${ty}) 的节点`)
      return idx
    }

    for (const y of [0, 4]) {
      const rzLeft = reactions[findNodeIndex(0, y) * dofs + 2]!
      const rzRight = reactions[findNodeIndex(L, y) * dofs + 2]!
      assert.ok(Math.abs(rzLeft - RA) / RA < 1e-8, `y=${y} 左支座 R_z=${rzLeft}，理论 R_A=${RA}`)
      assert.ok(Math.abs(rzRight - RB) / RB < 1e-8, `y=${y} 右支座 R_z=${rzRight}，理论 R_B=${RB}`)
    }

    // 3. 跨内 x = 2.2 处竖向挠度与欧拉-伯努利简支梁点荷载叠加对比（剪切变形占比很小，给 1% 容差）
    const I = (B * H ** 3) / 12
    const EI = E * I
    let wDown = 0
    for (let j = 0; j < xs.length; j += 1) {
      wDown += ssPointDeflectionDown(2.2, xs[j]!, Pj[j]!, L, EI)
    }
    const uz = displacements[findNodeIndex(2.2, 0) * dofs + 2]!
    const relDefl = Math.abs(uz - -wDown) / wDown
    t.diagnostic(
      `U2F fem-rs 求解：ΣRz=${sumRz.toFixed(3)} N（理论 ${totalLoad}），R_A=${RA.toFixed(1)} N / R_B=${RB.toFixed(1)} N，` +
        `u_z(x=2.2)=${(uz * 1000).toFixed(4)} mm（手算 ${(-wDown * 1000).toFixed(4)} mm，相对差 ${(relDefl * 100).toFixed(4)}%）`,
    )
    assert.ok(uz < 0, '竖向恒载下梁挠度应向下（负值）')
    assert.ok(relDefl < 0.01, `挠度相对误差 ${(relDefl * 100).toFixed(3)}% 应 < 1%`)
  },
)

test(
  'fem-rs 求解含孤儿角点的 U2F 双向梁格网格（内部边无梁）：求解收敛，支反力合力与对原点合力矩严格平衡',
  { skip: SKIP },
  async (t) => {
    const xs = [0, 2, 4, 6, 8]
    const ys = [0, 2, 4]
    const faces: { id: number; corners: readonly (readonly [number, number, number])[]; q: number }[] = []
    let fid = 201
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
          q: 3000,
        })
      }
    }
    const doc = buildU2fDoc({
      beamXs: xs,
      transverseXs: [0, 4, 8],
      supportFixedMask: 0b000111,
      facePolygons: faces,
    })
    const derived = deriveAnalysisModelV8(doc)
    const model = derived.model
    assert.equal(model.nodes.length, 13, '两根 X 梁 10 节点 + 三根 Y 梁中点 3 节点；(2,2)、(6,2) 无梁孤儿角点被剪枝剔除')
    assert.equal(model.elements.length, 8 + 6, '8 根 X 向梁段 + 6 根 Y 向梁段（均不切分）')

    const solver = new FemrsSolver({ load: createNodeLoader({ modulePath: FEMRS_PATH! }) })
    const legacy = toLegacyResult(await solver.solve(model))
    const result = legacy.cases['D']
    assert.ok(result !== undefined)
    const reactions = result.reactions!
    const dofs = model.dofs

    // 4 个角支座铰接（dof 3..5 无支座反力矩），全局静力平衡要求支反力对任意点合力矩 = -外荷载对任意点合力矩。
    let rx = 0
    let ry = 0
    let rz = 0
    let mx = 0
    let my = 0
    let mz = 0
    model.nodes.forEach((node, index) => {
      const R: [number, number, number] = [
        reactions[index * dofs]!,
        reactions[index * dofs + 1]!,
        reactions[index * dofs + 2]!,
      ]
      const [x, y, z] = node.coords
      rx += R[0]
      ry += R[1]
      rz += R[2]
      mx += y * R[2] - z * R[1]
      my += z * R[0] - x * R[2]
      mz += x * R[1] - y * R[0]
    })

    const totalArea = 32
    const W = 3000 * totalArea
    // 外荷载向下（-z），作用在 x_c=4、y_c=2 → 外荷载对原点力矩 (-W*? )：
    // M_applied = Σ r×F = (y_c*(-W), -x_c*(-W), 0) = (-2W, +4W, 0)（合力向右），反力矩与之等大反向。
    assert.ok(Math.abs(rx) < 1e-5 && Math.abs(ry) < 1e-5)
    assert.ok(Math.abs(rz - W) / W < 1e-8, `ΣR_z = ${rz}，应等于总竖向荷载 ${W}`)
    assert.ok(Math.abs(mx - W * 2) / (W * 2) < 1e-8, `ΣM_x 反力矩应为 ${W * 2}，实际 ${mx}`)
    assert.ok(Math.abs(my - -W * 4) / (W * 4) < 1e-8, `ΣM_y 反力矩应为 ${-W * 4}，实际 ${my}`)
    assert.ok(Math.abs(mz) < 1e-4, `ΣM_z 应为 0，实际 ${mz}`)

    t.diagnostic(
      `孤儿网格 U2F 求解全局平衡：ΣRz=${rz.toFixed(3)} N（理论 ${W}），` +
        `反力矩 M_x=${mx.toFixed(2)}（理论 ${W * 2}），M_y=${my.toFixed(2)}（理论 ${-W * 4}）`,
    )
  },
)
