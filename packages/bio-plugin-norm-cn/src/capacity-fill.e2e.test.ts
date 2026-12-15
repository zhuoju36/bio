import assert from 'node:assert/strict'
import { existsSync } from 'node:fs'
import { dirname, resolve } from 'node:path'
import { test } from 'node:test'
import { fileURLToPath } from 'node:url'

import { Context } from 'cordis'

import { newGuid } from '@building-in-one/bio-sdk'
import { CONVENTIONS, FORMAT_VERSION_COORDINATE, caseResultOf } from '@building-in-one/bio-struct-analysis'
import type {
  AnalysisType,
  DocumentLoadCase,
  LoadPattern,
  MaterialDef,
  ProjectDocumentV8,
  FrameSectionDef,
  Support,
} from '@building-in-one/bio-struct-analysis'
import { FemrsSolverPlugin } from '@building-in-one/bio-struct-solver-femrs'
import structWorkbenchPlugin from '@building-in-one/bio-plugin-struct-workbench'
import type { StructAnalysisService } from '@building-in-one/bio-plugin-struct-workbench'

import {
  NormCnPlugin,
  PLASTIC_HINGE_CAPACITY_PROVIDER_ID,
  PLASTIC_HINGE_CHECK_ID,
  plasticMomentCapacity,
} from './index.ts'
import { v8Fixture } from './test-support.ts'

/**
 * **真机端到端**：提案 → 回填 → 派生塑性单元 → 屈服。
 *
 * 链路（每一步都是真实实现，没有替身）：
 *
 * 1. 钢梁文档（两端都**没有** plasticHinge）→ workbench + femrs + norm-cn；
 * 2. `fillPlasticHinges(providerId, { gradeByMaterial })` 用规范提案回填两端容量
 *    —— 牌号只来自显式映射，材料名不参与；
 * 3. 派生出的单元类型里出现 `frame3d-plastic`（材料非线性单元）；
 * 4. `nonlinear-static` 加载到 `M = 1.2·M_pl`：端部位移明显大于线性解（> 1.5 倍），
 *    固定端弯矩超过 `M_pl` —— 塑性铰**确实屈服**；
 * 5. 再跑复核判据：回填值与规范值一致（pass）。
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

/* ─────────────────────────── 悬臂钢梁 ─────────────────────────── */

const L = 3

/**
 * 矩形钢梁 100×300 mm。
 *
 * 选矩形而非 H 型钢：`frame3d-plastic` 的 wasm 入口没有剪切面积参数，内核按
 * 矩形近似取 `κ·A`；H 型钢的 `Asu/Asv` 与 `5/6·A` 不等，适配层会显式拒绝。
 * 100 mm 厚落在 GB 50017-2017 表 4.4.1 的 >80~100 档（fy=315 MPa）。
 */
const SECTION: FrameSectionDef = {
  id: 11,
  name: '钢板 100×300',
  shape: 'rect',
  params: { b: 0.1, h: 0.3 },
}

/**
 * 材料名取 `Q355` 只为让**既有的**塑性铰复核判据跑通：那条判据（`strength-checks.ts`）
 * 是旧设计，按材料名取牌号。本任务的提案 API **不读这个名字**——牌号只来自
 * `gradeByMaterial`（见 `capacity-proposals.test.ts` 的"改文案数字不变"断言）。
 */
const STEEL: MaterialDef = {
  id: 2,
  name: 'Q355',
  kind: 'steel',
  E: 2.06e11,
  nu: 0.3,
  density: 7850,
}

const TIP_LOAD_CASE = '端部荷载'

/** 端部竖向荷载 P：使固定端弯矩达到 1.2·M_pl。 */
function tipLoad(mplMz: number): number {
  return (1.2 * mplMz) / L
}

function support(id: number, member: number, end: 'i' | 'j'): Support {
  return { id, target: { kind: 'member-end', member, end }, preset: 'fixed' }
}

function cantileverDocument(analysisType: AnalysisType, load: number): ProjectDocumentV8 {
  const patterns: readonly LoadPattern[] = [
    {
      id: 10,
      name: TIP_LOAD_CASE,
      kind: 'live',
      loads: [{ kind: 'nodal', member: 1, end: 'j', components: { fz: -load } }],
    },
  ]
  const loadCases: readonly DocumentLoadCase[] =
    analysisType === 'nonlinear-static'
      ? [
          {
            name: TIP_LOAD_CASE,
            type: 'nonlinear-static',
            loads: [{ pattern: TIP_LOAD_CASE, factor: 1 }],
            spec: {
              type: 'nonlinear-static',
              numSteps: 10,
              tolerance: 1e-6,
              maxIterations: 20,
              loadApplication: 'full',
            },
          },
        ]
      : [
          {
            name: TIP_LOAD_CASE,
            type: 'linear-static',
            loads: [{ pattern: TIP_LOAD_CASE, factor: 1 }],
            spec: { type: 'linear-static' },
          },
        ]

  return v8Fixture({
    formatVersion: FORMAT_VERSION_COORDINATE,
    guid: newGuid(),
    name: '悬臂钢梁（容量提案 → 回填 → 屈服）',
    units: 'SI',
    conventions: CONVENTIONS,
    specializations: [],
    codes: ['GB 50017-2017'],
    nextId: 20,
    members: [
      {
        id: 1,
        kind: 'frame',
        name: 'B1',
        sectionId: 11,
        materialId: 2,
        // alpha（硬化比）是**设计输入**，不是容量；两端容量仍为 free（未设置），
        // 由 fillPlasticHinges 回填。
        //
        // 显式取 0.1 而不是文档缺省（alpha=0 → 内核缺省 0.02）：在 1.2·M_pl 的
        // 载荷控制下，缺省硬化比会让内核的 `snapThroughSuspected` 诊断置位
        // （负主元数在屈服步增加），`run()` 按契约拒绝该结果。那是内核稳定性
        // 启发式与"小硬化比 + 力控制"的交互，不属于本任务；这里用与既有真机
        // 验收相同的 0.1，让用例专注在"提案 → 回填 → 屈服"这条链上。
        plasticHinge: { alpha: 0.1 },
        points: [
          [0, 0, 3],
          [L, 0, 3],
        ],
      },
    ],
    frameSections: [SECTION],
    surfaceSections: [],
    materials: [STEEL],
    groups: [],
    supports: [support(7, 1, 'i')],
    patterns,
    loadCases,
    loadCombinations: [],
    analysisConfig: {
      
      discretization: {},
      assumptions: { rigidDiaphragm: false, planeSection: true, slabInplaneStiffness: false },
    },
  })
}

/** IR 结点按构件端点顺序创建：梁 i 端是结点 1、j 端是结点 2。 */
function nodeDof(node: number, dof: number, dofs: number): number {
  return (node - 1) * dofs + dof
}

function relative(actual: number, expected: number, tolerance: number, label: string): void {
  const error = Math.abs((actual - expected) / expected)
  assert.ok(
    Number.isFinite(actual) && error <= tolerance,
    `${label}：实际 ${actual.toExponential(12)}、期望 ${expected.toExponential(12)}，相对误差 ${error.toExponential(3)} > ${tolerance}`,
  )
}

/* ─────────────────────────── 可选服务面的包装 ─────────────────────────── */

/*
 * 容量提案三个方法在服务接口上是**可选能力**（早期测试替身不必实现）。
 * 真机上 workbench 必然提供；这里显式断言，避免非空断言散落。
 */
function capacityProposals(
  analysis: StructAnalysisService,
  options?: { readonly gradeByMaterial?: Readonly<Record<number, string>> },
) {
  const method = analysis.plasticHingeProposals
  assert.ok(method !== undefined, '工作台必须提供 plasticHingeProposals')
  return method.call(analysis, options)
}

function capacityFill(
  analysis: StructAnalysisService,
  providerId: string,
  options?: { readonly gradeByMaterial?: Readonly<Record<number, string>> },
) {
  const method = analysis.fillPlasticHinges
  assert.ok(method !== undefined, '工作台必须提供 fillPlasticHinges')
  return method.call(analysis, providerId, options)
}

/* ─────────────────────────── 真机用例 ─────────────────────────── */

test(
  '真机：提案 → fillPlasticHinges → frame3d-plastic → nonlinear-static 屈服（端位移 > 1.5×线性）',
  { skip: SKIP },
  async (t) => {
    const modulePath = FEMRS_PATH
    if (modulePath === undefined) {
      t.skip('未找到 femrs 产物')
      return
    }

    // 规范 M_pl：整个用例的加载幅值由它派生（与回填走同一条容量公式）。
    // `SECTION` / `STEEL` 是 v6 夹具形状（shape + params、E 用 Pa）；规范容量函数
    // 同时接受 v8 截面与旧式 NormSection，类型上收窄一次即可（运行时同一份输入）。
    const mpl = plasticMomentCapacity(
      SECTION as unknown as Parameters<typeof plasticMomentCapacity>[0],
      STEEL as unknown as Parameters<typeof plasticMomentCapacity>[1],
      'Q355',
    )
    assert.ok(mpl, 'Q355 + 矩形 100×300 必须有规范 M_pl')
    relative(mpl.my, 2.3625e5, 1e-12, 'M_pl,v = WplV·fy')
    relative(mpl.mz, 7.0875e5, 1e-12, 'M_pl,w = WplW·fy')

    const load = tipLoad(mpl.mz)
    const baseMoment = load * L // 悬臂端部集中力 → 固定端弯矩 = P·L = 1.2·M_pl

    const ctx = new Context()
    const workbench = await ctx.plugin(structWorkbenchPlugin)
    const femrs = await ctx.plugin(FemrsSolverPlugin, { femrsModule: modulePath })
    const norm = await ctx.plugin(NormCnPlugin)

    try {
      /* ── 1. 线性参照解 ─────────────────────────────────────── */

      ctx.structAnalysis.open(cantileverDocument('linear', load))
      const linearCheck = ctx.structAnalysis.check()
      assert.equal(linearCheck.ok, true, `文档不应有 error：${JSON.stringify(linearCheck.issues)}`)
      const linearRun = await ctx.structAnalysis.run()
      assert.equal(linearRun.solverId, 'femrs')
      assert.ok(
        !(linearRun.result.provenance.elementTypes ?? []).includes('frame3d-plastic'),
        '没有 plasticHinge 时不应派生塑性单元',
      )
      const linearTip = caseResultOf(linearRun.result, TIP_LOAD_CASE)?.displacements
      assert.ok(linearTip, '线性结果应有位移')
      const linearTipUz = linearTip[nodeDof(2, 2, linearRun.dofs)] ?? Number.NaN
      assert.ok(Math.abs(linearTipUz) > 0, '端部竖向位移应非零')
      t.diagnostic(
        `线性：端部位移=${linearTipUz.toExponential(9)} m、inputHash=${linearRun.inputHash}`,
      )

      /* ── 2. 回填规范提案（牌号只来自显式映射） ─────────────── */

      ctx.structAnalysis.open(cantileverDocument('nonlinear-static', load))
      assert.equal(ctx.structAnalysis.check().ok, true)

      // 桩号 0：还没有任何提供者的牌号 → 无提案，note 指向 gradeByMaterial。
      const withoutGrade = capacityProposals(ctx.structAnalysis)
      assert.deepEqual(withoutGrade.proposals, [])
      assert.match(withoutGrade.notes.join('\n'), /没有显式钢牌号/)

      const filled = capacityFill(ctx.structAnalysis, PLASTIC_HINGE_CAPACITY_PROVIDER_ID, {
        gradeByMaterial: { 2: 'Q355' },
      })
      assert.deepEqual(filled.filled, [1], '两端都没设铰 → 应回填这根梁')
      assert.deepEqual(filled.skipped, [])

      const hinged = ctx.structAnalysis.document().members[0]?.plasticHinge
      assert.ok(hinged?.i && hinged?.j, '两端都应写入容量')
      relative(hinged.i.my, mpl.my, 1e-12, 'i 端 my 回填值')
      relative(hinged.i.mz, mpl.mz, 1e-12, 'i 端 mz 回填值')
      relative(hinged.j.my, mpl.my, 1e-12, 'j 端 my 回填值')
      relative(hinged.j.mz, mpl.mz, 1e-12, 'j 端 mz 回填值')

      // 回填后再看一眼提案：两端都已是规范值 → consistent。
      const recheck = capacityProposals(ctx.structAnalysis, {
        gradeByMaterial: { 2: 'Q355' },
      })
      assert.equal(recheck.proposals[0]?.status, 'consistent')

      /* ── 3. 派生含 frame3d-plastic + 非线性求解 ────────────── */

      const nonlinearRun = await ctx.structAnalysis.run()
      assert.equal(nonlinearRun.solverId, 'femrs')
      const elementTypes = nonlinearRun.result.provenance.elementTypes ?? []
      assert.ok(
        elementTypes.includes('frame3d-plastic'),
        `回填后应派生 frame3d-plastic，实际单元类型：${elementTypes.join('、')}`,
      )

      const nonlinearCase = caseResultOf(nonlinearRun.result, TIP_LOAD_CASE)
      assert.ok(nonlinearCase, '非线性结果应有参考工况')
      const nonlinearTip = nonlinearCase.displacements
      assert.ok(nonlinearTip, '非线性结果应有位移')
      const nonlinearTipUz = nonlinearTip[nodeDof(2, 2, nonlinearRun.dofs)] ?? Number.NaN

      /* ── 4. 断言"确实屈服" ────────────────────────────────── */

      assert.ok(Number.isFinite(nonlinearTipUz))
      const amplification = Math.abs(nonlinearTipUz) / Math.abs(linearTipUz)
      assert.ok(
        amplification > 1.5,
        `塑性铰未充分屈服：线性端部位移 ${linearTipUz} m、非线性 ${nonlinearTipUz} m，` +
          `放大 ${amplification.toFixed(3)} 倍（要求 > 1.5）`,
      )

      const endForces = nonlinearCase.globalEndForces
      assert.ok(endForces, 'frame3d-plastic 应导出端力（globalEndForces，bases=local）')
      assert.deepEqual(endForces.bases, ['local'])
      const start = endForces.offsets[0]!
      const baseMw = endForces.values[start + 5] ?? Number.NaN // i 端局部 Mw（段长 12）
      relative(Math.abs(baseMw), baseMoment, 1e-6, '固定端 |Mw|')
      assert.ok(
        Math.abs(baseMw) > mpl.mz,
        `固定端 |Mw|=${Math.abs(baseMw)} N·m 应超过 M_pl=${mpl.mz} N·m（说明铰已进入屈服段）`,
      )

      /* ── 5. 回填值经复核判据确认与规范一致 ────────────────── */

      const checks = ctx.structAnalysis
        .runChecks({ checkIds: [PLASTIC_HINGE_CHECK_ID] })
        .filter((result) => result.checkId === PLASTIC_HINGE_CHECK_ID)
      assert.deepEqual(
        checks.map((result) => [result.inputs['end'], result.verdict]),
        [
          ['i', 'pass'],
          ['j', 'pass'],
        ],
        '回填的就是规范 Wpl·fy，两端复核都应 pass',
      )

      t.diagnostic(
        `回填→非线性：线性端部位移=${linearTipUz.toExponential(9)} m、` +
          `非线性端部位移=${nonlinearTipUz.toExponential(9)} m（放大 ${amplification.toFixed(3)} 倍）；` +
          `固定端 |Mw|=${Math.abs(baseMw).toExponential(9)} N·m、M_pl=${mpl.mz.toExponential(9)} N·m；` +
          `单元类型=${elementTypes.join('、')}`,
      )
    } finally {
      await norm.dispose()
      await femrs.dispose()
      await workbench.dispose()
    }
  },
)
