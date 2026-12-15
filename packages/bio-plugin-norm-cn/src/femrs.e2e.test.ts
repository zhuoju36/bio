import assert from 'node:assert/strict'
import { existsSync } from 'node:fs'
import { dirname, resolve } from 'node:path'
import { test } from 'node:test'
import { fileURLToPath } from 'node:url'

import { Context } from 'cordis'

import { newGuid } from '@building-in-one/bio-sdk'
import { CONVENTIONS, FORMAT_VERSION_COORDINATE } from '@building-in-one/bio-struct-analysis'
import type {
  DocumentLoadCase,
  LoadPattern,
  MaterialDef,
  ProjectDocumentV8,
  FrameSectionDef,
} from '@building-in-one/bio-struct-analysis'
import { MultistoryPlugin } from '@building-in-one/bio-plugin-struct-multistory'
import { FemrsSolverPlugin } from '@building-in-one/bio-struct-solver-femrs'
import structWorkbenchPlugin from '@building-in-one/bio-plugin-struct-workbench'

import { FRAME_DRIFT_RATIO_CHECK_ID, FRAME_DRIFT_RATIO_LIMIT, NormCnPlugin } from './index.ts'
import { v8Fixture } from './test-support.ts'

/**
 * **真机端到端**：门式刚架 → `ctx.structAnalysis.run()` → `runChecks()` →
 * 逐条打印 verdict / demand / capacity。
 *
 * 这是唯一不替身的一环：替身能证明判据口径（`index.test.ts` 里 ratio 可手算），
 * 证明不了"规范判据真的吃到了内核算出来的位移"。
 *
 * 没有 femrs 产物时跳过（wasm 是构建物、不入库）；显式给了 `FEMRS_MODULE`
 * 却找不到则**直接失败**——悄悄跳过会让"我明明指定了模块"变成没有测试。
 */

const HERE = dirname(fileURLToPath(import.meta.url))
const ENV_MODULE = process.env['FEMRS_MODULE']
const ENV_MODULE_PATH =
  ENV_MODULE === undefined || ENV_MODULE === '' ? undefined : resolve(process.cwd(), ENV_MODULE)
if (ENV_MODULE_PATH !== undefined && !existsSync(ENV_MODULE_PATH)) {
  throw new Error(`FEMRS_MODULE 指向的 femrs 产物不存在: ${ENV_MODULE_PATH}`)
}

const CANDIDATES = [
  ...(ENV_MODULE_PATH === undefined ? [] : [ENV_MODULE_PATH]),
  // 从包内 src 上溯 4 层 = software-automation（仓库与 fem-rs 同级）
  resolve(HERE, '../../../../fem-rs/crates/fem-wasm/pkg/femrs.js'),
  resolve(HERE, '../../../../../fem-rs/crates/fem-wasm/pkg/femrs.js'),
  resolve(process.cwd(), 'fem-rs/crates/fem-wasm/pkg/femrs.js'),
  resolve(process.cwd(), '../fem-rs/crates/fem-wasm/pkg/femrs.js'),
]

const FEMRS_PATH = CANDIDATES.find((candidate) => existsSync(candidate))
const SKIP =
  FEMRS_PATH === undefined
    ? '未找到 femrs 的 WASM 产物（先在其仓库执行 wasm-pack build --target nodejs，或设 FEMRS_MODULE）'
    : false

/* ─────────────────────────── 门式刚架文档 ─────────────────────────── */

const COLUMN_SECTION: FrameSectionDef = {
  id: 4,
  name: '柱 400×400',
  shape: 'rect',
  params: { b: 0.4, h: 0.4 },
}

const BEAM_SECTION: FrameSectionDef = {
  id: 5,
  name: '梁 300×600',
  shape: 'rect',
  params: { b: 0.3, h: 0.6 },
}

const C30: MaterialDef = { id: 6, name: 'C30', kind: 'concrete', E: 3.0e10, density: 2500 }

/**
 * 门式刚架：两根柱 + 一根梁，柱脚固接，一个 0–4 m 的楼层分组。
 *
 * 风载取 **300 kN** 单点水平荷载：目的不是"真实风压"，而是让层间位移角
 * 明显超过 1/550，使真机输出里同时出现 pass 与 fail 两种判据
 * （恒载对称、水平位移约为 0 → pass；风载与基本组合 → fail）。
 */
function portalFrameDocument(): ProjectDocumentV8 {
  const patterns: readonly LoadPattern[] = [
    {
      id: 10,
      name: '恒载',
      kind: 'dead',
      loads: [{ kind: 'line', member: 3, direction: 'local-v', q: -30_000 }],
    },
    {
      id: 11,
      name: '风载',
      kind: 'wind',
      loads: [{ kind: 'nodal', member: 1, end: 'j', components: { fx: 300_000 } }],
    },
  ]
  const loadCases: readonly DocumentLoadCase[] = [
    { name: '恒载', type: 'linear-static', loads: [{ pattern: '恒载', factor: 1  }], spec: { type: 'linear-static' } },
    { name: '风载', type: 'linear-static', loads: [{ pattern: '风载', factor: 1  }], spec: { type: 'linear-static' } },
  ]

  return v8Fixture({
    formatVersion: FORMAT_VERSION_COORDINATE,
    guid: newGuid(),
    name: '门式刚架（规范验算真机端到端）',
    units: 'SI',
    conventions: CONVENTIONS,
    specializations: ['multistory'],
    codes: [],
    nextId: 30,
    members: [
      {
        id: 1,
        kind: 'frame',
        name: 'C1',
        sectionId: 4,
        materialId: 6,
        points: [
          [0, 0, 0],
          [0, 0, 4],
        ],
      },
      {
        id: 2,
        kind: 'frame',
        name: 'C2',
        sectionId: 4,
        materialId: 6,
        points: [
          [6, 0, 0],
          [6, 0, 4],
        ],
      },
      {
        id: 3,
        kind: 'frame',
        name: 'B1',
        sectionId: 5,
        materialId: 6,
        points: [
          [0, 0, 4],
          [6, 0, 4],
        ],
      },
    ],
    frameSections: [COLUMN_SECTION, BEAM_SECTION],
    surfaceSections: [],
    materials: [C30],
    groups: [
      { id: 20, kind: 'storey', name: '1层', order: 0, attributes: { elevation: 0, height: 4 } },
    ],
    supports: [
      { id: 7, target: { kind: 'member-end', member: 1, end: 'i' }, preset: 'fixed' },
      { id: 8, target: { kind: 'member-end', member: 2, end: 'i' }, preset: 'fixed' },
    ],
    patterns,
    loadCases,
    loadCombinations: [
      // v4：组合按工况名索引；门式刚架的组合仍是线性叠加。
      { name: '基本组合', kind: 'linear-add', factors: { 恒载: 1.2, 风载: 1.4 } },
    ],
    analysisConfig: {
      
      discretization: {},
      assumptions: { rigidDiaphragm: false, planeSection: true, slabInplaneStiffness: false },
    },
  })
}

test('真机：门式刚架 run() → runChecks() 得到逐工况判据', { skip: SKIP }, async (t) => {
  const modulePath = FEMRS_PATH
  if (modulePath === undefined) {
    // 只为类型收窄：SKIP 已经保证走到这里时一定有路径。
    t.skip('未找到 femrs 产物')
    return
  }

  const ctx = new Context()
  const workbench = await ctx.plugin(structWorkbenchPlugin)
  const femrs = await ctx.plugin(FemrsSolverPlugin, { femrsModule: modulePath })
  const multistory = await ctx.plugin(MultistoryPlugin)
  const norm = await ctx.plugin(NormCnPlugin)

  try {
    ctx.structAnalysis.open(portalFrameDocument())
    assert.equal(
      ctx.structAnalysis.check().ok,
      true,
      `文档不应有 error：${JSON.stringify(ctx.structAnalysis.check().issues)}`,
    )

    const run = await ctx.structAnalysis.run()
    assert.equal(run.solverId, 'femrs')

    // 只取位移角条文：本文件验证的是"特化指标 → 位移角判定"这一条链；
    // 抗弯强度 / 塑性铰复核的端到端见 strength-e2e.test.ts。
    const results = ctx.structAnalysis.runChecks({ checkIds: [FRAME_DRIFT_RATIO_CHECK_ID] })

    // ── 判据结构 ──────────────────────────────────────────────
    assert.deepEqual(
      results.map((result) => result.caseName).sort(),
      ['基本组合', '恒载', '风载'].sort(),
      '一个楼层 × 三个工况 = 三条判据（工况名原样取自 result.cases 的键）',
    )
    assert.ok(
      results.every((result) => result.verdict !== 'skipped'),
      `真机上不该跳过（multistory 已装）：${JSON.stringify(results.map((r) => r.skipReason))}`,
    )
    for (const result of results) {
      assert.equal(result.checkId, FRAME_DRIFT_RATIO_CHECK_ID)
      assert.equal(result.capacity, FRAME_DRIFT_RATIO_LIMIT)
      assert.equal(result.unit, 'rad')
      assert.deepEqual(result.target, { kind: 'group', id: 20 })
      assert.equal(result.inputs['inputHash'], run.inputHash, '每条判据绑定这一次求解')
      assert.ok(Number.isFinite(result.demand), '作用必须是内核算出来的有限数值')
      // 判据自洽：verdict 必须与 demand/capacity 的比较一致。
      assert.equal(
        result.verdict,
        (result.demand ?? Number.NaN) <= FRAME_DRIFT_RATIO_LIMIT ? 'pass' : 'fail',
      )
    }

    const byCase = new Map(results.map((result) => [result.caseName, result]))
    const dead = byCase.get('恒载')
    const wind = byCase.get('风载')
    const combo = byCase.get('基本组合')
    assert.ok(dead && wind && combo)

    // 恒载对称 → 水平位移只剩数值噪声（真机上是 µm 级）→ 远小于限值。
    assert.equal(dead.verdict, 'pass')
    assert.ok(
      (dead.demand ?? 1) < FRAME_DRIFT_RATIO_LIMIT / 100,
      `恒载层间位移角应远小于限值，实际 ${String(dead.demand)}`,
    )

    // 300 kN 单点水平力 → 明显超限（数值不在测试里断言，只断言方向）。
    assert.equal(wind.verdict, 'fail')
    assert.ok((wind.demand ?? 0) > FRAME_DRIFT_RATIO_LIMIT)

    // 基本组合的位移 = 1.2×恒载 + 1.4×风载；恒载水平分量只剩数值噪声，故约为 1.4×风载。
    // 容差按绝对量给：噪声项与风载大小无关，用相对容差会在这一项上误伤。
    assert.ok(
      Math.abs((combo.demand ?? 0) - 1.4 * (wind.demand ?? 0)) <= 1e-4,
      `基本组合位移角应约为风载的 1.4 倍：combo=${String(combo.demand)} wind=${String(wind.demand)}`,
    )

    // ── 真机实际输出（报告里直接引用这些诊断） ─────────────────
    for (const result of results) {
      t.diagnostic(
        `${String(result.caseName)}：verdict=${result.verdict} ` +
          `demand=${(result.demand ?? Number.NaN).toExponential(6)} ` +
          `capacity=${(result.capacity ?? Number.NaN).toExponential(6)} ` +
          `unit=${String(result.unit)} inputHash=${String(result.inputs['inputHash'])}`,
      )
    }
    t.diagnostic(
      `判据文字：${String(results[0]?.criterion)}；条文：${String(results[0]?.codeVersion)}`,
    )
    t.diagnostic(
      `inputHash=${run.inputHash}，solver=${run.solverId}，` +
        `elapsedMs=${String(run.elapsedMs)}`,
    )
  } finally {
    await norm.dispose()
    await multistory.dispose()
    await femrs.dispose()
    await workbench.dispose()
  }
})
