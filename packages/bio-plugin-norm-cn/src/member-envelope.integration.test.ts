import assert from 'node:assert/strict'
import { test } from 'node:test'

import { Context } from 'cordis'

import { newGuid } from '@building-in-one/bio-sdk'
import {
  CONVENTIONS,
  FORMAT_VERSION,
  documentV7FromV6Shape,
} from '@building-in-one/bio-struct-analysis'
import type {
  AnalysisModel,
  CaseOutcome,
  CaseResult,
  ElementLocalEndForces,
  MaterialDef,
  ProjectDocument,
  FrameSectionDef,
  SolveResult,
  StructSolverService,
  ProjectDocumentV7,
} from '@building-in-one/bio-struct-analysis'
import structWorkbenchPlugin from '@building-in-one/bio-plugin-struct-workbench'

import { BENDING_STRENGTH_CHECK_ID, NormCnPlugin } from './index.ts'

/**
 * **装配级端到端**：真实派生 + 真实 `runChecks` 装配，端力用替身求解器。
 *
 * 这条用例回答单元测试回答不了的问题：判据从
 * `CheckContext.memberElements` 拿到的映射、按桩号重建的段截面，与
 * **派生真正写进 `model.elements` 的截面**是不是同一口径。断言分两层：
 *
 *  1. 判据结论（控制段 / 利用率）与手算一致；
 *  2. 派生写出的 `props.Wu` 与判据重建的段 `Wu` 逐段一致——若不在此断言，
 *     "同口径"只是注释里的承诺（判据内部的交叉核对会先把它变成 skipped，
 *     这里再独立钉住数值）。
 *
 * 不用 femrs，也不需要 wasm：求解器只负责把"每段两端弯矩"放进
 * `localEndForces`，验算链路（文档 → 派生 → memberElements → 包络）全是真实现。
 */

const Q355: MaterialDef = { id: 2, name: 'Q355', kind: 'steel', E: 2.06e11, nu: 0.3 }
const ROOT: FrameSectionDef = { id: 21, name: '变截面根部', shape: 'rect', params: { b: 0.01, h: 0.6 } }
const TIP: FrameSectionDef = { id: 22, name: '变截面端部', shape: 'rect', params: { b: 0.01, h: 0.3 } }

/** 4 m 变截面悬臂：根部 10×600 mm → 端部 10×300 mm，linear、每区间 2 段。 */
function taperDocument(): ProjectDocumentV7 {
  return documentV7FromV6Shape(taperDocumentV6()).document
}

function taperDocumentV6(): ProjectDocument {
  return {
    formatVersion: FORMAT_VERSION,
    guid: newGuid(),
    name: '变截面悬臂（包络装配测试）',
    units: 'SI',
    conventions: CONVENTIONS,
    specializations: [],
    codes: ['GB 50017-2017'],
    nextId: 30,
    members: [
      {
        id: 1,
        kind: 'frame',
        name: 'B1',
        materialId: 2,
        points: [
          [0, 0, 3],
          [4, 0, 3],
        ],
        taper: {
          kind: 'linear',
          stations: [
            { at: 0, sectionId: 21 },
            { at: 1, sectionId: 22 },
          ],
        },
        taperSegments: 2,
      },
    ],
    frameSections: [ROOT, TIP],
    surfaceSections: [],
    materials: [Q355],
    groups: [],
    supports: [{ id: 7, target: { kind: 'member-end', member: 1, end: 'i' }, preset: 'fixed' }],
    patterns: [
      {
        id: 10,
        name: '端部荷载',
        kind: 'live',
        loads: [{ kind: 'nodal', member: 1, end: 'j', components: { fz: -1000 } }],
      },
    ],
    loadCases: [
      {
        name: '恒载',
        type: 'linear-static',
        loads: [{ pattern: '端部荷载', factor: 1 }],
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

/** 多单元端力表：i 端取负、j 端取正（与 `stress.ts` 同口径）。 */
function endForcesFor(
  entries: readonly (readonly [elementId: number, myI: number, myJ: number])[],
): ElementLocalEndForces {
  const values = new Float64Array(12 * entries.length)
  const offsets = new Uint32Array(entries.length + 1)
  const elementIds = new Uint32Array(entries.length)
  const bases: ('local' | 'global')[] = []
  const types: string[] = []
  for (const [index, [elementId, myI, myJ]] of entries.entries()) {
    const start = index * 12
    offsets[index] = start
    offsets[index + 1] = start + 12
    elementIds[index] = elementId
    bases.push('local')
    types.push('frame3d')
    values[start + 4] = -myI
    values[start + 10] = myJ
  }
  return { values, offsets, elementIds, bases, types }
}

/** 替身求解器：不按荷载算，直接把"沿杆长弯矩图"写进每个单元的端力。 */
function envelopeSolver(captured: { model?: AnalysisModel }): StructSolverService {
  return {
    solverId: 'envelope-fake',
    solverVersion: '0.0.0',
    supportedTypes: ['frame3d'],
    async solve(model): Promise<SolveResult> {
      captured.model = model
      // 两段变截面梁：跨中（两段交界）弯矩最大 120 kN·m，两端为 20 / 0 kN·m。
      const entries = model.elements.map((element, index): readonly [number, number, number] =>
        index === 0 ? [element.id, 20_000, 120_000] : [element.id, 120_000, 0],
      )
      const result: CaseResult = { localEndForces: endForcesFor(entries) }
      const cases: Record<string, CaseOutcome> = {}
      // `model.cases` 是数组：必须按 `name` 取工况名（用 Object.keys 会得到
      // 下标 "0"/"1"，结果名与 `model.cases` 对不上，判据就拿不到该工况的荷载）。
      for (const loadCase of model.cases ?? []) {
        cases[loadCase.name] = { kind: 'static', result }
      }
      return {
        cases,
        combinations: {},
        statuses: {},
        problems: {},
        provenance: {
          solverId: 'envelope-fake',
          solverVersion: '0.0.0',
          inputHash: 'fake',
          elementTypes: ['frame3d'],
          timestamp: new Date(0).toISOString(),
        },
      }
    },
  }
}

function closeTo(actual: number | undefined, expected: number, label: string): void {
  assert.ok(actual !== undefined && Number.isFinite(actual), `${label}：实际 ${String(actual)} 不是有限数`)
  const error = Math.abs((actual - expected) / expected)
  assert.ok(error <= 1e-12, `${label}：实际 ${actual}、期望 ${expected}，相对误差 ${error.toExponential(3)} > 1e-12`)
}

test('装配：派生 memberElements + 变截面段截面与派生同口径，控制段取弯矩最大 / 截面较小处', async () => {
  const ctx = new Context()
  const captured: { model?: AnalysisModel } = {}
  const workbenchScope = await ctx.plugin(structWorkbenchPlugin)
  const registration = ctx.structSolvers.register(envelopeSolver(captured))
  const normScope = await ctx.plugin(NormCnPlugin)
  try {
    const document = taperDocument()
    ctx.structAnalysis.open(document)
    const run = await ctx.structAnalysis.run()
    assert.equal(run.solverId, 'envelope-fake')

    const results = ctx.structAnalysis.runChecks({ checkIds: [BENDING_STRENGTH_CHECK_ID] })
    assert.equal(results.length, 1)
    const [bending] = results
    assert.ok(bending)

    // 若段截面与派生不同口径，判据会 skipped；能给结论本身就说明映射与截面都对上了。
    assert.equal(bending.verdict, 'fail')
    assert.equal(bending.inputs['segmentCount'], 2)
    assert.equal(bending.inputs['controllingSegmentIndex'], 1, '段 1（at 0.5→1）截面更小，同样 120 kN·m 下控制')
    assert.equal(bending.inputs['controllingSegmentSectionSource'], 'taper-linear')
    // 手算：段 1 中点 at=0.75 → h = 0.6 + (0.3−0.6)×0.75 = 0.375 m；
    // W = 0.01×0.375²/6 = 2.34375e-4 m³；Q355 10 mm → f=305 MPa → M_e = 71 484.375 N·m。
    closeTo(bending.capacity, 71_484.375, '段 1 的 M_e = W·f')
    assert.equal(bending.demand, 120_000)
    closeTo(bending.inputs['controllingSegmentRatio'] as number | undefined, 120_000 / 71_484.375, '段 1 利用率')

    // 独立核对"同口径"：派生写进单元的 Wu 与判据重建段截面的 Wu 一致。
    const model = captured.model
    assert.ok(model !== undefined, '求解器必须收到派生后的模型')
    const derivedWu = model.elements.map((element) => {
      const props = element.props
      assert.ok(props !== undefined, '默认派生必须写单元 props')
      const value = props['Wu']
      if (typeof value !== 'number') {
        throw new Error('默认派生必须把 Wu 写进单元 props（判据要交叉核对这条口径）')
      }
      return value
    })
    assert.equal(derivedWu.length, 2)
    closeTo(derivedWu[0], 4.59375e-4, '派生段 0 的 props.Wu')
    closeTo(derivedWu[1], 2.34375e-4, '派生段 1 的 props.Wu')
  } finally {
    registration.dispose()
    await normScope.dispose()
    await workbenchScope.dispose()
  }
})
