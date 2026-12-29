/**
 * P5.2 派生层单测（ADR-0040）：实体面压力、刚性连接 → MPC、实体温度。
 *
 * 覆盖决策点：
 *  - 面压力：按 (单元, 面) 求和、乘样式系数、q=0 不写 IR、面号/目标/分析类型显式失败；
 *  - 刚性连接：两端落已派生结点（不新建）、默认掩码（实体 3 / 框架 6）、显式掩码、
 *    自连接 / 端点无结点显式失败、空数组不写键（旧 IR 逐位不变）；
 *  - 实体温度：线性 hex8 均匀升温写 IR；hex8-tl 拒绝（非线性模型）。
 */
import assert from 'node:assert/strict'
import { test } from 'node:test'

import type { LoadPattern, StructMaterial } from '@building-in-one/bio-struct-analysis'

import { deriveAnalysisModel } from './derive.ts'
import type { StructMember, StructModel } from './model.ts'
import { materialOf, rectFrameSection, solidSection } from './test-support.ts'

const STEEL: StructMaterial = materialOf({ id: 'mat-1', name: 'Q355', kind: 'steel', E: 200e9, nu: 0.3, density: 7850, alphaT: 1.2e-5 })

const SECTION = rectFrameSection('sec-10', '400×400', 'mat-1', 0.4, 0.4)

const CUBE: readonly (readonly [number, number, number])[] = [
  [0, 0, 0],
  [1, 0, 0],
  [1, 1, 0],
  [0, 1, 0],
  [0, 0, 1],
  [1, 0, 1],
  [1, 1, 1],
  [0, 1, 1],
]

function solidMember(patch: Readonly<Record<string, unknown>> = {}): StructMember {
  return { id: 1, kind: 'solid', sectionId: 'sec-solid-1',
    vertices: CUBE, ...patch } as unknown as StructMember
}

function frameMember(patch: Readonly<Record<string, unknown>> = {}): StructMember {
  return {
    id: 2,
    kind: 'frame',
    sectionId: 'sec-10',
    points: [
      [1.001, 0, 0],
      [4, 0, 0],
    ],
    ...patch,
  } as unknown as StructMember
}

const FORCE_PATTERN: LoadPattern = {
  id: 1,
  name: '恒载样式',
  kind: 'dead',
  selfWeightMultiplier: 0,
  loads: [{ kind: 'nodal', member: 1, end: 'i', components: { fx: 1000 } }],
} as unknown as LoadPattern

function linearCase(name = '恒载'): NonNullable<StructModel['loadCases']> {
  return [
    {
      name,
      type: 'linear-static',
      loads: [{ pattern: '恒载样式', factor: 1 }],
      spec: { type: 'linear-static' },
    },
  ] as never
}

function model(patch: Partial<StructModel> = {}): StructModel {
  return {
    name: 'P5.2 派生夹具',
    members: patch.members ?? [solidMember()],
    materials: [STEEL],
    frameSections: [SECTION],
    surfaceSections: [],
    solidSections: [solidSection('sec-solid-1', '体块钢材', 'mat-1')],
    supports: patch.supports ?? [],
    patterns: patch.patterns ?? [FORCE_PATTERN],
    loadCases: patch.loadCases ?? linearCase(),
    ...(patch.rigidLinks === undefined ? {} : { rigidLinks: patch.rigidLinks }),
  } as StructModel
}

function patternWith(load: Record<string, unknown>, factor = 1): LoadPattern {
  return {
    id: 1,
    name: '恒载样式',
    kind: 'dead',
    selfWeightMultiplier: 0,
    loads: [load],
  } as unknown as LoadPattern
}

function caseWith(name = '恒载'): NonNullable<StructModel['loadCases']> {
  return [
    {
      name,
      type: 'linear-static',
      loads: [{ pattern: '恒载样式', factor: 1 }],
      spec: { type: 'linear-static' },
    },
  ] as never
}

/* ─────────────── 面压力 ─────────────── */

test('P5.2 派生：面压力 → IR facePressures（乘系数、按 (单元,面) 求和）', () => {
  const derived = deriveAnalysisModel(
    model({
      patterns: [
        {
          id: 1,
          name: '恒载样式',
          kind: 'dead',
          selfWeightMultiplier: 0,
          loads: [
            { kind: 'face-pressure', member: 1, face: 6, q: 1e6 },
            { kind: 'face-pressure', member: 1, face: 6, q: 0.5e6 },
            { kind: 'face-pressure', member: 1, face: 2, q: -2e5 },
          ],
        } as unknown as LoadPattern,
      ],
      loadCases: caseWith(),
    }),
  )
  const pressures = derived.model.cases?.[0]?.facePressures ?? []
  const sorted = [...pressures].sort((a, b) => a.face - b.face)
  assert.deepEqual(sorted, [
    { element: 1, face: 2, q: -2e5 },
    { element: 1, face: 6, q: 1.5e6 },
  ])
  // 没有面压力的模型不写这个键（旧 IR / 哈希逐位不变）。
  assert.equal('facePressures' in (deriveAnalysisModel(model()).model.cases?.[0] ?? {}), false)
})

test('P5.2 派生：面压力 q=0 / 面号越界 / 目标非体块 / 模态 → 显式失败或跳过', () => {
  const derive = (loads: readonly Record<string, unknown>[]) =>
    deriveAnalysisModel(
      model({
        members: [solidMember(), frameMember()],
        patterns: [
          {
            id: 1,
            name: '恒载样式',
            kind: 'dead',
            selfWeightMultiplier: 0,
            loads: [...loads],
          } as unknown as LoadPattern,
        ],
        loadCases: caseWith(),
      }),
    )
  // q=0：不写 IR（乘样式系数后为 0 的正常结果）。
  const zero = derive([{ kind: 'face-pressure', member: 1, face: 1, q: 0 }])
  assert.deepEqual(zero.model.cases?.[0]?.facePressures ?? [], [])
  assert.throws(() => derive([{ kind: 'face-pressure', member: 1, face: 7, q: 1e5 }]), /face-pressure-face-invalid/)
  assert.throws(
    () => derive([{ kind: 'face-pressure', member: 2, face: 1, q: 1e5 }]),
    /face-pressure-member-not-solid/,
  )
  const modal: StructModel = model({
    patterns: [patternWith({ kind: 'face-pressure', member: 1, face: 1, q: 1e5 })],
    loadCases: [
      {
        name: '模态',
        type: 'modal',
        loads: [{ pattern: '恒载样式', factor: 1 }],
        spec: { type: 'modal', numModes: 3 },
      },
    ] as never,
  })
  assert.throws(() => deriveAnalysisModel(modal), /face-pressure-analysis-unsupported/)
})

/* ─────────────── 刚性连接 ─────────────── */

test('P5.2 派生：刚性连接 → mpcs，实体端默认 3 平动 / 框架-框架默认 6 自由度', () => {
  const derived = deriveAnalysisModel(
    model({
      members: [
        solidMember(),
        frameMember(),
        frameMember({
          id: 3,
          points: [
            [4.001, 0, 0],
            [7, 0, 0],
          ],
        }),
      ],
      rigidLinks: [
        // 体块顶点 (1,0,0) ↔ 框架 i 端 (1.001,0,0)：默认 3 平动。
        { id: 1, positions: [[1, 0, 0], [1.001, 0, 0]] },
        // 两段框架 j/i（错开 1 mm）：默认 6 自由度。
        { id: 2, positions: [[4, 0, 0], [4.001, 0, 0]] },
        // 显式只绑平动。
        { id: 3, positions: [[1, 1, 0], [1, 1, 1]], dofs: 0b111 },
      ],
    }),
  )
  const mpcs = derived.model.mpcs ?? []
  assert.equal(mpcs.length, 3)
  assert.deepEqual(mpcs[0]?.dofs, [0, 1, 2])
  assert.deepEqual(mpcs[1]?.dofs, [0, 1, 2, 3, 4, 5])
  assert.deepEqual(mpcs[2]?.dofs, [0, 1, 2])
  // 结点号是派生结点 id，不是文档 id。
  for (const mpc of mpcs) {
    assert.ok(derived.model.nodes.some((node) => node.id === mpc.master))
    assert.ok(derived.model.nodes.some((node) => node.id === mpc.slave))
    assert.notEqual(mpc.master, mpc.slave)
  }
  // 没有刚性连接的模型不写 mpcs 键。
  assert.equal('mpcs' in deriveAnalysisModel(model()).model, false)
})

test('P5.2 派生：刚性连接自连接 / 端点无结点 → 显式失败', () => {
  assert.throws(
    () =>
      deriveAnalysisModel(
        model({ rigidLinks: [{ id: 1, positions: [[0, 0, 0], [0, 0, 0]] }] }),
      ),
    /rigid-link-self-connection/,
  )
  assert.throws(
    () =>
      deriveAnalysisModel(
        model({ rigidLinks: [{ id: 1, positions: [[0, 0, 0], [9, 9, 9]] }] }),
      ),
    /rigid-link-anchor-missing/,
  )
  assert.throws(
    () =>
      deriveAnalysisModel(
        model({ rigidLinks: [{ id: 1, positions: [[0, 0, 0], [1, 0, 0]], dofs: 128 }] }),
      ),
    /rigid-link-dofs-invalid/,
  )
})

test('P5.2 派生：实体端显式绑转动 → warning（不传弯矩），默认掩码不受影响', () => {
  const derived = deriveAnalysisModel(
    model({
      members: [solidMember(), frameMember()],
      rigidLinks: [{ id: 1, positions: [[1, 0, 0], [1.001, 0, 0]], dofs: 0b111111 }],
    }),
  )
  const warning = derived.warnings.find(
    (item) => item.code === 'rigid-link-solid-rotation-not-transferred',
  )
  assert.ok(warning)
  assert.match(warning.message, /不会传递弯矩/)
  assert.deepEqual(derived.model.mpcs?.[0]?.dofs, [0, 1, 2, 3, 4, 5])
})

/* ─────────────── 实体温度 ─────────────── */

test('P5.2 派生：实体温度只均匀升温；hex8-tl 自动忽略并警告', () => {
  const derived = deriveAnalysisModel(
    model({
      patterns: [patternWith({ kind: 'temperature', member: 1, dtUniform: 20, alpha: 1.2e-5 })],
      loadCases: caseWith(),
    }),
  )
  const thermal = derived.model.cases?.[0]?.temperatureLoads ?? []
  assert.equal(thermal.length, 1)
  assert.equal(thermal[0]?.dtUniform, 20)
  assert.equal(thermal[0]?.alpha, 1.2e-5)

  const nonlinear: StructModel = model({
    patterns: [patternWith({ kind: 'temperature', member: 1, dtUniform: 20, alpha: 1.2e-5 })],
    loadCases: [
      {
        name: '非线性',
        type: 'nonlinear-static',
        loads: [{ pattern: '恒载样式', factor: 1 }],
        spec: {
          type: 'nonlinear-static',
          numSteps: 5,
          tolerance: 1e-8,
          maxIterations: 20,
          loadApplication: 'full',
        },
      },
    ] as never,
  })
  const nonlinearResult = deriveAnalysisModel(nonlinear)
  const warning = nonlinearResult.warnings.find(
    (candidate) => candidate.code === 'temperature-load-auto-ignored',
  )
  assert.ok(warning !== undefined)
  assert.match(warning.message, /hex8-tl/)
  assert.equal(nonlinearResult.model.cases?.[0]?.temperatureLoads?.length ?? 0, 0)
})
