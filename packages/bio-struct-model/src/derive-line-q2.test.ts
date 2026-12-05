/**
 * 线荷载两端集度（`LineLoad.q2`）的派生契约测试（P6.5 §7）。
 *
 * 三条互斥的路径必须逐条钉住：
 *  - **没有 q2**（旧文档）：IR 形状与改造前**逐位一致**（components 一个值、无 ramp）；
 *  - **q2 === q**：语义上就是均布，不写 ramp（否则两种等价输入得到两个 hash）；
 *  - **q2 ≠ q**：`components` = i 端集度、`ramp` = j 端集度（三角形 / 梯形），
 *    交给适配层的 `setFrameLoad`。
 */
import assert from 'node:assert/strict'
import { test } from 'node:test'

import { newGuid } from '@building-in-one/bio-core'
import { CONVENTIONS, FORMAT_VERSION } from '@building-in-one/bio-struct-analysis'
import type {
  FrameSection,
  LoadPattern,
  StructMaterial,
} from '@building-in-one/bio-struct-analysis'

import { deriveAnalysisModel } from './derive.ts'
import { materialOf, rectFrameSection } from './test-support.ts'
import type { TestDocument } from './test-support.ts'

const BEAM_SECTION: FrameSection = rectFrameSection('sec-5', '梁 300×600', 'mat-6', 0.3, 0.6)
const C30: StructMaterial = materialOf({ id: 'mat-6', name: 'C30', kind: 'concrete', E: 3.0e10 })

function beamDocument(loads: readonly unknown[]): TestDocument {
  const patterns: readonly LoadPattern[] = [
    { id: 10, name: '恒载', kind: 'dead', loads: loads as LoadPattern['loads'] },
  ]
  return {
    formatVersion: FORMAT_VERSION,
    guid: newGuid(),
    name: '线荷载分布',
    units: 'SI',
    conventions: CONVENTIONS,
    specializations: [],
    codes: [],
    nextId: 10,
    members: [
      {
        id: 1,
        kind: 'frame',
        sectionId: 'sec-5',
        points: [
          [0, 0, 0],
          [6, 0, 0],
        ],
      },
    ],
    frameSections: [BEAM_SECTION],
    surfaceSections: [],
    solidSections: [],
    materials: [C30],
    groups: [],
    supports: [],
    patterns,
    loadCases: [
      {
        name: '恒载',
        type: 'linear-static',
        loads: [{ pattern: '恒载', factor: 1 }],
        spec: { type: 'linear-static' },
      },
    ],
    loadCombinations: [],
    analysisConfig: {
      discretization: {},
      assumptions: { rigidDiaphragm: false, planeSection: true, slabInplaneStiffness: false },
    },
  }
}

function firstElementLoad(loads: readonly unknown[]) {
  const result = deriveAnalysisModel(beamDocument(loads))
  const elementLoads = result.model.cases?.[0]?.elementLoads ?? []
  assert.equal(elementLoads.length, 1, '一根构件一条线荷载')
  return elementLoads[0]!
}

/* ─────────────────────────── 逐位兼容 ─────────────────────────── */

test('线荷载：没有 q2 走既有均布路径（components 一个值、没有 ramp）', () => {
  const load = firstElementLoad([{ kind: 'line', member: 1, direction: 'local-z', q: -10_000 }])
  assert.deepEqual(load.components, [0, 0, -10_000, 0, 0, 0])
  assert.equal(load.ramp, undefined, '旧文档的 IR 形状不能因为 q2 存在而改变')
})

test('线荷载：q2 === q 视为均布，不写 ramp（等价输入得到同一份 IR）', () => {
  const load = firstElementLoad([
    { kind: 'line', member: 1, direction: 'local-z', q: -10_000, q2: -10_000 },
  ])
  assert.deepEqual(load.components, [0, 0, -10_000, 0, 0, 0])
  assert.equal(load.ramp, undefined)
})

/* ─────────────────────────── 三角形 / 梯形 ─────────────────────────── */

test('线荷载：三角形（i 端 0）→ components 为 0、ramp 为 j 端集度', () => {
  const load = firstElementLoad([
    { kind: 'line', member: 1, direction: 'local-z', q: 0, q2: -12_000 },
  ])
  assert.deepEqual(load.components, [0, 0, 0, 0, 0, 0])
  assert.deepEqual(load.ramp, [0, 0, -12_000, 0, 0, 0])
})

test('线荷载：梯形（两端不同）按样式系数缩放到两端集度', () => {
  const result = deriveAnalysisModel(
    (() => {
      const document = beamDocument([
        { kind: 'line', member: 1, direction: 'local-y', q: -2_000, q2: -6_000 },
      ])
      return {
        ...document,
        loadCases: document.loadCases.map((loadCase) => ({
          ...loadCase,
          loads: [{ pattern: '恒载', factor: 2 }],
        })),
      }
    })(),
  )
  const load = result.model.cases?.[0]?.elementLoads?.[0]
  assert.ok(load !== undefined)
  assert.deepEqual(load.components, [0, -4_000, 0, 0, 0, 0])
  assert.deepEqual(load.ramp, [0, -12_000, 0, 0, 0, 0])
})

test('线荷载：分段构件（taper）每段都带同样的两端集度', () => {
  const document = beamDocument([
    { kind: 'line', member: 1, direction: 'local-z', q: -10_000, q2: -20_000 },
  ])
  const tapered: TestDocument = {
    ...document,
    members: document.members.map((member) => ({
      ...member,
      taper: {
        kind: 'linear',
        stations: [
          { at: 0, sectionId: 'sec-5' },
          { at: 1, sectionId: 'sec-5' },
        ],
      },
      taperSegments: 2,
    })),
  }
  const result = deriveAnalysisModel(tapered)
  const loads = result.model.cases?.[0]?.elementLoads ?? []
  assert.equal(loads.length, 2)
  for (const load of loads) {
    assert.deepEqual(load.components, [0, 0, -10_000, 0, 0, 0])
    assert.deepEqual(load.ramp, [0, 0, -20_000, 0, 0, 0])
  }
})

/* ─────────────────────────── 拒绝 ─────────────────────────── */

test('线荷载：q2 非有限 / 两端都 0 → 显式失败（不静默当作均布）', () => {
  assert.throws(
    () =>
      deriveAnalysisModel(
        beamDocument([{ kind: 'line', member: 1, direction: 'local-z', q: -1000, q2: Number.NaN }]),
      ),
    /j 端集度 q2=.*不是有限数值/,
  )
  assert.throws(
    () =>
      deriveAnalysisModel(
        beamDocument([{ kind: 'line', member: 1, direction: 'local-z', q: 0, q2: 0 }]),
      ),
    /line-load-empty/,
  )
})
