import assert from 'node:assert/strict'
import { existsSync } from 'node:fs'
import { dirname, resolve } from 'node:path'
import { test } from 'node:test'
import { fileURLToPath } from 'node:url'

import { Context } from 'cordis'

import { newGuid } from '@building-in-one/bio-sdk'
import { CONVENTIONS, FORMAT_VERSION_COORDINATE, caseResultOf } from '@building-in-one/bio-struct-analysis'
import type {
  DocumentLoadCase,
  LoadPattern,
  MaterialDef,
  ProjectDocument,
  FrameSectionDef,
  Support,
} from '@building-in-one/bio-struct-analysis'
import { FemrsSolverPlugin } from '@building-in-one/bio-struct-solver-femrs'
import structWorkbenchPlugin from '@building-in-one/bio-plugin-struct-workbench'

import {
  BENDING_STRENGTH_CHECK_ID,
  PLASTIC_HINGE_CHECK_ID,
  NormCnPlugin,
  plasticMomentCapacity,
} from './index.ts'
import { v8Fixture } from './test-support.ts'

/**
 * **真机端到端**：规范强度 → 承载力 → 塑性单元。
 *
 * 链路（每一步都是真实实现，没有替身）：
 *
 * 1. 文档 → 派生 → `femrs` 线性静力 → `runChecks()`：
 *    钢梁抗弯 `|M|/(W·f) > 1` → `fail`；
 * 2. `plasticMomentCapacity(section, material, 'Q355')` 按 GB 50017-2017
 *    表 4.4.1 的 `fy` 算出 `M_pl = Wpl·fy`；
 * 3. 把 `M_pl` 填进 `DocumentMember.plasticHinge`，分析类型改
 *    `nonlinear-static` → 派生 `frame3d-plastic` → 内核 Newton 求解；
 * 4. 断言"塑性铰真的屈服"：柱脚/梁端弯矩超过 `M_pl`，且端部位移明显大于
 *    线性弹性解；
 * 5. 再跑 `runChecks()`：塑性铰容量与规范值一致（pass），抗弯仍超限（fail）。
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
 * 选矩形而不是 H 型钢，是因为 `frame3d-plastic` 的 wasm 入口**没有剪切面积参数**，
 * 内核固定按矩形近似取 `κ·A`；H 型钢的 `Asu/Asv` 与 `5/6·A` 不相等，适配层会
 * 显式拒绝（见 `bio-struct-solver-femrs` 的 `#assertPlasticHingeShearAreas`）。
 * 矩形截面的 `Asu = Asv = 5/6·A`，正好满足该单元的既有能力边界。
 * 规范表按 100 mm 厚取 >80~100 档（fy=315、f=270 MPa）。
 */
const SECTION: FrameSectionDef = {
  id: 11,
  name: '钢板 100×300',
  shape: 'rect',
  params: { b: 0.1, h: 0.3 },
}

/** Q355：材料名就是牌号（强度属规范，材料只给 E/nu/density）。 */
const Q355: MaterialDef = {
  id: 2,
  name: 'Q355',
  kind: 'steel',
  E: 2.06e11,
  nu: 0.3,
  density: 7850,
}

const TIP_LOAD_CASE = '端部荷载'

/** 端部竖向荷载 P：使固定端弯矩达到 1.2·M_pl（明确超过弹性容量与塑性容量）。 */
function tipLoad(mplMy: number): number {
  return (1.2 * mplMy) / L
}

function support(id: number, member: number, end: 'i' | 'j'): Support {
  return { id, target: { kind: 'member-end', member, end }, preset: 'fixed' }
}

function cantileverDocument(load: number): ProjectDocument {
  const patterns: readonly LoadPattern[] = [
    {
      id: 10,
      name: TIP_LOAD_CASE,
      kind: 'live',
      loads: [{ kind: 'nodal', member: 1, end: 'j', components: { fz: -load } }],
    },
  ]
  const loadCases: readonly DocumentLoadCase[] = [
    {
      name: TIP_LOAD_CASE,
      type: 'linear-static',
      loads: [{ pattern: TIP_LOAD_CASE, factor: 1 }],
      spec: { type: 'linear-static' },
    },
  ]

  return {
    formatVersion: FORMAT_VERSION_COORDINATE,
    guid: newGuid(),
    name: '悬臂钢梁（强度 → 塑性铰端到端）',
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
        points: [
          [0, 0, 3],
          [L, 0, 3],
        ],
      },
    ],
    frameSections: [SECTION],
    surfaceSections: [],
    materials: [Q355],
    groups: [],
    supports: [support(7, 1, 'i')],
    patterns,
    loadCases,
    loadCombinations: [],
    analysisConfig: {
      
      discretization: {},
      assumptions: { rigidDiaphragm: false, planeSection: true, slabInplaneStiffness: false },
    },
  }
}

/** 位移数组的结点序号约定：IR 结点按构件端点顺序创建，梁 i 端是结点 1、j 端是结点 2。 */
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

/* ─────────────────────────── 真机用例 ─────────────────────────── */

test(
  '真机：规范强度 → M_pl → plasticHinge → nonlinear-static，塑性铰确实屈服',
  { skip: SKIP },
  async (t) => {
    const modulePath = FEMRS_PATH
    if (modulePath === undefined) {
      t.skip('未找到 femrs 产物')
      return
    }

    // 先算规范 M_pl（整个用例的输入都由它派生）。
    // 与 capacity-fill 同一口径：v6 夹具形状显式转成规范容量函数的输入。
    const mpl = plasticMomentCapacity(
      SECTION as unknown as Parameters<typeof plasticMomentCapacity>[0],
      Q355 as unknown as Parameters<typeof plasticMomentCapacity>[1],
      'Q355',
    )
    assert.ok(mpl, 'Q355 + HW300×300 必须有规范 M_pl')
    // 矩形 WplW = b·h²/4 = 2.25e-3 m³；fy=315 MPa（>80~100 档）→ 708750 N·m。
    relative(mpl.my, 2.3625e5, 1e-12, 'M_pl,v = WplV·fy')
    relative(mpl.mz, 7.0875e5, 1e-12, 'M_pl,w = WplW·fy')

    const load = tipLoad(mpl.mz)
    const baseMoment = load * L // 固定端弯矩（悬臂、端部集中力）
    const document = cantileverDocument(load)

    const ctx = new Context()
    const workbench = await ctx.plugin(structWorkbenchPlugin)
    const femrs = await ctx.plugin(FemrsSolverPlugin, { femrsModule: modulePath })
    const norm = await ctx.plugin(NormCnPlugin)

    try {
      /* ── 1. 线性：规范抗弯判据超限 ─────────────────────────── */

      ctx.structAnalysis.open(v8Fixture(document))
      const linearCheck = ctx.structAnalysis.check()
      assert.equal(linearCheck.ok, true, `文档不应有 error：${JSON.stringify(linearCheck.issues)}`)

      const linearRun = await ctx.structAnalysis.run()
      assert.equal(linearRun.solverId, 'femrs')

      const [bending] = ctx.structAnalysis.runChecks({ checkIds: [BENDING_STRENGTH_CHECK_ID] })
      assert.ok(bending)
      assert.equal(bending.verdict, 'fail', '1.2·M_pl 必然超过弹性抗弯 W·f（M_pl > M_e）')
      assert.equal(bending.inputs['grade'], 'Q355')
      assert.equal(bending.inputs['thicknessMm'], 100, '矩形较小边 100 mm → >80~100 强度档')
      assert.deepEqual(bending.inputs['thicknessGroup'], [80, 100])
      relative(bending.demand ?? Number.NaN, baseMoment, 1e-9, '线性端力 |M|max')
      // 弹性容量与塑性容量的关系：M_pl / M_e = Wpl/W ≈ 1.2–1.3（形状系数）。
      assert.ok(
        (bending.capacity ?? 0) < mpl.mz,
        `弹性容量 W·f=${String(bending.capacity)} 应小于塑性容量 Wpl·fy=${mpl.mz}`,
      )
      t.diagnostic(
        `线性：verdict=${bending.verdict}、|M|max=${String(bending.demand)} N·m、` +
          `W·f=${String(bending.capacity)} N·m、M_pl=${mpl.mz} N·m、` +
          `inputHash=${linearRun.inputHash}`,
      )

      const linearTip = caseResultOf(linearRun.result, TIP_LOAD_CASE)?.displacements
      assert.ok(linearTip, '线性结果应有位移')
      const linearTipUz = linearTip[nodeDof(2, 2, linearRun.dofs)] ?? Number.NaN
      assert.ok(Math.abs(linearTipUz) > 0, '端部竖向位移应非零')

      /* ── 2. 填塑性铰 + 非线性静力 ─────────────────────────── */

      const nonlinearDocument: ProjectDocument = {
        ...document,
        // v4：非线性是工况属性（塑性铰端到端需要 nonlinear-static 工况）。
        loadCases: document.loadCases.map((loadCase) => ({
          ...loadCase,
          type: 'nonlinear-static' as const,
          spec: {
            type: 'nonlinear-static' as const,
            numSteps: 10,
            tolerance: 1e-6,
            maxIterations: 20,
            loadApplication: 'full' as const,
          },
        })),
        members: document.members.map((member) =>
          member.id === 1
            ? {
                ...member,
                // 两端都填规范值：i 端（固定端）M=1.2·M_pl 会屈服；j 端弯矩≈0，不屈服。
                // 一致性判据因此对两端都能给出 pass，而不是被"防屈服的 1e12"污染。
                plasticHinge: {
                  i: { my: mpl.my, mz: mpl.mz },
                  j: { my: mpl.my, mz: mpl.mz },
                  alpha: 0.1,
                },
              }
            : member,
        ),
      }

      ctx.structAnalysis.open(v8Fixture(nonlinearDocument))
      const nonlinearCheck = ctx.structAnalysis.check()
      assert.equal(nonlinearCheck.ok, true, `非线性文档不应有 error：${JSON.stringify(nonlinearCheck.issues)}`)

      const nonlinearRun = await ctx.structAnalysis.run()
      assert.equal(nonlinearRun.solverId, 'femrs')
      const nonlinearCase = caseResultOf(nonlinearRun.result, TIP_LOAD_CASE)
      assert.ok(nonlinearCase, '非线性结果应有参考工况')
      const nonlinearTip = nonlinearCase.displacements
      assert.ok(nonlinearTip, '非线性结果应有位移')
      const nonlinearTipUz = nonlinearTip[nodeDof(2, 2, nonlinearRun.dofs)] ?? Number.NaN

      // ① 塑性铰真的屈服：同荷载下端部位移明显大于线性弹性解。
      assert.ok(Number.isFinite(nonlinearTipUz))
      assert.ok(
        Math.abs(nonlinearTipUz) > Math.abs(linearTipUz) * 1.2,
        `塑性铰未屈服：线性端部位移 ${linearTipUz} m、非线性 ${nonlinearTipUz} m，` +
          '非线性应包含额外的塑性转角贡献',
      )

      // ② 端力：固定端弯矩 = P·L = 1.2·M_pl（力控制平衡），且确实超过 M_pl。
      const endForces = nonlinearCase.globalEndForces
      assert.ok(endForces, 'frame3d-plastic 应导出端力（globalEndForces，bases=local）')
      assert.deepEqual(endForces.bases, ['local'])
      const start = endForces.offsets[0]!
      const baseMw = endForces.values[start + 5] ?? Number.NaN // i 端局部 Mw（段长 12，已由求解器保证）
      relative(Math.abs(baseMw), baseMoment, 1e-6, '固定端 |Mw|')
      assert.ok(
        Math.abs(baseMw) > mpl.mz,
        `固定端 |Mw|=${Math.abs(baseMw)} N·m 应超过 M_pl=${mpl.mz} N·m（说明铰已进入屈服段）`,
      )
      t.diagnostic(
        `非线性：线性端部位移=${linearTipUz.toExponential(9)} m、` +
          `非线性端部位移=${nonlinearTipUz.toExponential(9)} m（放大 ${(nonlinearTipUz / linearTipUz).toFixed(3)} 倍）；` +
          `固定端 |Mw|=${Math.abs(baseMw).toExponential(9)} N·m、M_pl=${mpl.mz.toExponential(9)} N·m`,
      )

      /* ── 3. 非线性结果上再跑两条判据 ───────────────────────── */

      const after = ctx.structAnalysis.runChecks({
        checkIds: [BENDING_STRENGTH_CHECK_ID, PLASTIC_HINGE_CHECK_ID],
      })

      const bendingAfter = after.filter((result) => result.checkId === BENDING_STRENGTH_CHECK_ID)
      assert.equal(bendingAfter.length, 1)
      assert.equal(bendingAfter[0]?.verdict, 'fail', '端力 1.2·M_pl 仍超过弹性 W·f')
      assert.equal(bendingAfter[0]?.inputs['demandSource'], 'globalEndForces')

      const hingeResults = after.filter((result) => result.checkId === PLASTIC_HINGE_CHECK_ID)
      assert.equal(hingeResults.length, 2, 'i / j 两端各一条')
      assert.deepEqual(
        hingeResults.map((result) => [result.inputs['end'], result.verdict]),
        [
          ['i', 'pass'],
          ['j', 'pass'],
        ],
        '用户填入的就是规范 Wpl·fy，两端都应判一致',
      )
      for (const result of hingeResults) {
        relative(Number(result.inputs['userMy']), mpl.my, 1e-15, `${String(result.inputs['end'])} 端 userMy`)
        assert.equal(result.inputs['grade'], 'Q355')
        assert.equal(result.inputs['thicknessMm'], 100)
      }
      t.diagnostic(
        `塑性铰复核：${hingeResults
          .map(
            (result) =>
              `${String(result.inputs['end'])} 端 userMy=${String(result.inputs['userMy'])}、` +
              `规范=${String(result.inputs['normativeMy'])}、verdict=${result.verdict}`,
          )
          .join('；')}`,
      )
      t.diagnostic(`inputHash：线性 ${linearRun.inputHash} → 非线性 ${nonlinearRun.inputHash}`)
    } finally {
      await norm.dispose()
      await femrs.dispose()
      await workbench.dispose()
    }
  },
)
