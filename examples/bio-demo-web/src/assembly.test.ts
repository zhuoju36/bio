import assert from 'node:assert/strict'
import { existsSync } from 'node:fs'
import { dirname, resolve } from 'node:path'
import { test } from 'node:test'
import { fileURLToPath } from 'node:url'

import {
  FORMAT_VERSION,
  hashAnalysisModel,
} from '@building-in-one/bio-struct-analysis'
import { caseResultOf, isEnvelopeCaseResult } from '@building-in-one/bio-struct-analysis'
import type {
  AnalysisModel,
  ProjectDocumentV8,
  SolveResult,
} from '@building-in-one/bio-struct-analysis'
import { StructModelStore } from '@building-in-one/bio-struct-model'
import { FemrsSolver, createNodeLoader } from '@building-in-one/bio-struct-solver-femrs'

import { normalizeOpenDocument } from './document.ts'
import { toV6View } from '@building-in-one/bio-struct-analysis/test-only'
import { buildWorkspace } from './model.ts'

/**
 * 装配链路测试：**版本门** + 真机 femrs 求解。
 *
 * 这里覆盖的不是迁移函数的返回值（那在 `bio-struct-analysis` 里），
 * 而是本演示真正走的路径：
 *
 * ```
 * 原始文档（v1 / v2）→ normalizeOpenDocument → ctx.structAnalysis.open → run → 响应
 * ```
 *
 * 没有 femrs 产物时跳过集成部分（wasm 是构建物、不入库），但版本门测试照跑。
 */

const HERE = dirname(fileURLToPath(import.meta.url))
const ENV_MODULE = process.env['FEMRS_MODULE']
const ENV_MODULE_PATH =
  ENV_MODULE === undefined || ENV_MODULE === '' ? undefined : resolve(process.cwd(), ENV_MODULE)
if (ENV_MODULE_PATH !== undefined && !existsSync(ENV_MODULE_PATH)) {
  throw new Error(`FEMRS_MODULE 指向的 femrs 产物不存在: ${ENV_MODULE_PATH}`)
}

/**
 * 候选路径：环境变量优先，其次按仓库相对位置探测。
 *
 * 显式给了却找不到 → 直接失败（悄悄跳过会让"我明明指定了模块"变成没有测试）；
 * 完全没给且探测不到 → 跳过。
 */
const CANDIDATES = [
  ...(ENV_MODULE_PATH === undefined ? [] : [ENV_MODULE_PATH]),
  resolve(HERE, '../../../../../fem-rs/crates/fem-wasm/pkg/femrs.js'),
  resolve(process.cwd(), 'fem-rs/crates/fem-wasm/pkg/femrs.js'),
  resolve(process.cwd(), '../fem-rs/crates/fem-wasm/pkg/femrs.js'),
]

const FEMRS_PATH = CANDIDATES.find((candidate) => existsSync(candidate))
const SKIP =
  FEMRS_PATH === undefined
    ? '未找到 femrs 的 WASM 产物（先在其仓库执行 wasm-bindgen，或设 FEMRS_MODULE）'
    : false

/** 一个工况的位移分量最大值与反力分量和（与 /tmp 基准脚本同一口径）。 */
function summarize(result: SolveResult, name: string): {
  maxU: number
  sumRx: number
  sumRz: number
} {
  const caseResult = caseResultOf(result, name)
  if (caseResult === undefined) {
    throw new Error(`结果里没有工况 ${JSON.stringify(name)}；实际有 ${Object.keys(result.cases).join('、')}`)
  }
  let maxU = 0
  for (const value of caseResult.displacements ?? []) maxU = Math.max(maxU, Math.abs(value))
  let sumRx = 0
  let sumRz = 0
  const reactions = caseResult.reactions ?? []
  for (let index = 0; index < reactions.length; index += 6) {
    sumRx += reactions[index] ?? 0
    sumRz += reactions[index + 2] ?? 0
  }
  return { maxU, sumRx, sumRz }
}


/* ─────────────────────────── 版本门（无需 femrs） ─────────────────────────── */

/** 去掉 I part 的上下翼缘区分字段并标成 v9：构造一份真实遗留 v9 夹具。 */
function v9Fixture(document: ProjectDocumentV8): Record<string, unknown> {
  const clone = JSON.parse(JSON.stringify(document)) as {
    formatVersion: number
    frameSections?: { parts?: Record<string, unknown>[] }[]
  }
  for (const section of clone.frameSections ?? []) {
    for (const part of section.parts ?? []) {
      if (part['shape'] === 'I') {
        delete part['bottomFlangeWidth']
        delete part['bottomFlangeThickness']
      }
    }
  }
  clone.formatVersion = 9
  return clone as unknown as Record<string, unknown>
}

test('版本门：当前 v10 文档原样打开', () => {
  const workspace = buildWorkspace('portal-frame')
  const document = normalizeOpenDocument(workspace.document)

  assert.equal(document.formatVersion, FORMAT_VERSION)
  assert.equal(document, workspace.document, '当前文档原样返回，不做任何改写')
})

test('版本门：v9 文档经唯一迁移打开为 v10（I part 下翼缘 = 上翼缘）', () => {
  const current = buildWorkspace('steel-frame').document
  const v9 = v9Fixture(current)
  const migrated = normalizeOpenDocument(v9)

  assert.equal(migrated.formatVersion, FORMAT_VERSION)
  const hPart = migrated.frameSections.find((section) => section.name === 'H400×300×10×16')
    ?.parts[0]
  assert.ok(hPart?.shape === 'I', '钢框架夹具是 I 截面')
  assert.equal(hPart.bottomFlangeWidth, hPart.flangeWidth, 'v9 等翼缘迁移后下翼缘 = 上翼缘')
  assert.equal(hPart.bottomFlangeThickness, hPart.flangeThickness)
  assert.equal(normalizeOpenDocument(migrated), migrated, '已是 v10 的文档不再改写')
})

test('版本门：v8 及更早文档显式拒绝（不做迁移）', () => {
  const current = buildWorkspace('portal-frame')
  const v6Shape = toV6View(current.document)
  for (const version of [4, 5, 6, 7, 8]) {
    assert.throws(
      () => normalizeOpenDocument({ ...v6Shape, formatVersion: version }),
      (error: unknown) => {
        assert.ok(error instanceof Error)
        assert.match(error.message, /format-version-unsupported/)
        assert.match(error.message, /只支持 v10/)
        assert.match(error.message, /v8 及更早版本不做迁移/)
        return true
      },
      `v${version} 文档必须被拒绝`,
    )
  }
  assert.throws(() => normalizeOpenDocument(null), /document-malformed/)
})

test('版本门：v3 文档显式拒绝，文案说明只支持 v10', () => {
  assert.throws(
    // v3 及更早是破坏性变更（ADR-0024），不提供迁移。
    () => normalizeOpenDocument({ ...buildWorkspace('portal-frame').document, formatVersion: 3 }),
    (error: unknown) => {
      assert.ok(error instanceof Error)
      assert.match(error.message, /format-version-unsupported/)
      assert.match(error.message, /只支持 v10/)
      assert.match(error.message, /ADR-0021/)
      return true
    },
  )
})

/* ─────────────────────── 真机：两个演示工作区 + v1 升级 ─────────────────────── */

/* ───────────── 退化路径：As=∞ 复现迁移前的 Euler 基准 ───────────── */

/**
 * 旧内核（Euler–Bernoulli）时代记录的真机基准（git 历史里的 assembly 基准）。
 *
 * 对拍方式：**当前内核** + IR props `Asu=Asv=Infinity`（内核据此令 φ=0）
 * + ν 缺省 0.3（wasm 兼容缺省；旧内核写死的也是 0.3，`1.0+0.3` 与 `1+0.3`
 * 是同一个 f64）。除"有没有剪切变形"外，新旧内核在这条路径上的弯曲刚度块、
 * 扭转刚度与等效节点荷载逐项相同——所以这组值能证明**退化路径没有走样**，
 * 而不只是"与闭式解吻合"。
 *
 * 基准只记录了 7 位有效数字（量化误差 ~5e-10 m）；若退化路径仍带剪切，
 * 偏差会是 0.26%~5.8% 量级（比量子大 6 个数量级），绝不会被这条容差放过。
 */
const EULER_ERA_BASELINES = [
  { workspace: 'portal-frame', caseName: '恒载', maxU: 1.015246e-3 },
  { workspace: 'portal-frame', caseName: '风载', maxU: 1.599975e-3 },
  { workspace: 'portal-frame', caseName: '基本组合', maxU: 2.246042e-3 },
  { workspace: 'cantilever', caseName: '端部荷载', maxU: 8.888889e-3 },
] as const

/**
 * 旧内核时代记录的 inputHash（git 历史里的 assembly 基准）。
 *
 * 对拍方式：把当前派生 IR 里的 `nu`/`Asu`/`Asv` 三个键删掉再哈希。
 * 若逐位回到旧值，说明本次派生改动**就是**多了这三个键、没有别的语义漂移——
 * 这比"数值接近"更硬，也解释了新基准里 inputHash 为什么全变。
 */
const EULER_ERA_INPUT_HASHES: Readonly<Record<string, string>> = {
  'portal-frame': 'be023790',
  cantilever: 'ae985e2c',
}

test('真机：As=∞ 复现迁移前的 Euler 基准（退化路径等价旧内核）', { skip: SKIP }, async (t) => {
  const modulePath = FEMRS_PATH
  if (modulePath === undefined) {
    t.skip('未找到 femrs 产物')
    return
  }
  const solver = new FemrsSolver({ load: createNodeLoader({ modulePath }) })

  /** 从演示文档派生 IR；`eulerBernoulli` 时把主方向剪切面积显式设为 ∞。 */
  const modelOf = (workspace: string, eulerBernoulli: boolean): AnalysisModel => {
    const document = normalizeOpenDocument(buildWorkspace(workspace).document)
    const derived = StructModelStore.from(document).derive()
    if (!eulerBernoulli) return derived.model
    return {
      ...derived.model,
      elements: derived.model.elements.map((element) => ({
        ...element,
        props: {
          ...element.props,
          Asv: Number.POSITIVE_INFINITY,
          Asw: Number.POSITIVE_INFINITY,
        },
      })),
    }
  }

  const maxAbs = (values: Float64Array | undefined): number => {
    let max = 0
    for (const value of values ?? []) max = Math.max(max, Math.abs(value))
    return max
  }

  /** 反力分量和（与 {@link summarize} 同口径）。 */
  const reactionSums = (reactions: Float64Array | undefined): { rx: number; rz: number } => {
    let rx = 0
    let rz = 0
    for (let index = 0; index < (reactions?.length ?? 0); index += 6) {
      rx += reactions?.[index] ?? 0
      rz += reactions?.[index + 2] ?? 0
    }
    return { rx, rz }
  }

  const eulerValues = new Map<string, number>()

  for (const workspace of ['portal-frame', 'cantilever'] as const) {
    const euler = await solver.solve(modelOf(workspace, true))
    // 同一模型走默认 κ·A：用来证明位移差确实来自剪切、反力确实不受影响。
    const timoshenko = await solver.solve(modelOf(workspace, false))

    for (const baseline of EULER_ERA_BASELINES.filter((item) => item.workspace === workspace)) {
      const eulerCombination = euler.combinations[baseline.caseName]
      const timoshenkoCombination = timoshenko.combinations[baseline.caseName]
      const eulerCase =
        caseResultOf(euler, baseline.caseName) ??
        (eulerCombination !== undefined && !isEnvelopeCaseResult(eulerCombination)
          ? eulerCombination
          : undefined)
      const timoshenkoCase =
        caseResultOf(timoshenko, baseline.caseName) ??
        (timoshenkoCombination !== undefined && !isEnvelopeCaseResult(timoshenkoCombination)
          ? timoshenkoCombination
          : undefined)
      assert.ok(eulerCase !== undefined && timoshenkoCase !== undefined, `${workspace}/${baseline.caseName} 应有结果`)

      const eulerMaxU = maxAbs(eulerCase.displacements)
      const timoshenkoMaxU = maxAbs(timoshenkoCase.displacements)
      eulerValues.set(`${workspace}/${baseline.caseName}`, eulerMaxU)

      const residual = Math.abs(eulerMaxU - baseline.maxU)
      t.diagnostic(
        `${workspace}/${baseline.caseName}: As=∞ maxU=${eulerMaxU.toPrecision(17)} m，` +
          `旧基准 ${baseline.maxU} m，残差 ${residual.toExponential(3)} m（量化量 5e-10 m）；` +
          `默认 κ·A 为 ${timoshenkoMaxU.toPrecision(17)} m（大 ${(((timoshenkoMaxU / eulerMaxU) - 1) * 100).toFixed(2)}%）`,
      )
      assert.ok(
        residual <= 5e-10,
        `${workspace}/${baseline.caseName}: As=∞ 未复现旧基准 maxU=${baseline.maxU}，实际 ${eulerMaxU}`,
      )

      // 反力必须与默认 κ·A 的求解一致：剪切假设只加柔度，不改静力平衡。
      const eulerReactions = reactionSums(eulerCase.reactions)
      const timoshenkoReactions = reactionSums(timoshenkoCase.reactions)
      assert.ok(
        Math.abs(eulerReactions.rz - timoshenkoReactions.rz) <= 1e-6 * Math.max(1, Math.abs(eulerReactions.rz)) &&
          Math.abs(eulerReactions.rx - timoshenkoReactions.rx) <= 1e-6 * Math.max(1, Math.abs(eulerReactions.rx)),
        `${workspace}/${baseline.caseName}: 反力随剪切假设改变（As=∞ ΣRz=${eulerReactions.rz} / ` +
          `ΣRx=${eulerReactions.rx}，κ·A ΣRz=${timoshenkoReactions.rz} / ΣRx=${timoshenkoReactions.rx}）——` +
          '平衡条件不该变，先查错再改基准。',
      )

      // 默认 κ·A 的位移必须更大（剪切柔度），说明差异确实来自剪切变形。
      assert.ok(
        timoshenkoMaxU > eulerMaxU,
        `${workspace}/${baseline.caseName}: 默认 κ·A 的位移没有比 As=∞ 大，剪切变形没有生效`,
      )
    }
  }

  // 更精确的旧记录（struct-ui-wiring.test.ts 历史注释）：1.0152457325e-3 m，
  // 记录到 11 位有效数字，量化误差 5e-14 m。残差远小于该量子，说明旧值就是
  // 当前 As=∞ 结果按记录精度四舍五入得到的数——这是"退化路径等价旧内核"的直接证据。
  const precise = eulerValues.get('portal-frame/恒载')
  assert.ok(precise !== undefined)
  const preciseResidual = Math.abs(precise - 1.0152457325e-3)
  t.diagnostic(
    `portal-frame/恒载 精确旧记录 1.0152457325e-3 m，As=∞ 残差 ${preciseResidual.toExponential(3)} m（量化量 5e-14 m）`,
  )
  assert.ok(
    preciseResidual <= 5e-14,
    `As=∞ 未复现 11 位精确旧记录：残差 ${preciseResidual.toExponential(3)} m`,
  )

  // 旧 inputHash 对拍：删掉新增的 nu/Asu/Asv 后，哈希必须逐位回到旧值。
  for (const [workspace, oldHash] of Object.entries(EULER_ERA_INPUT_HASHES)) {
    const document = normalizeOpenDocument(buildWorkspace(workspace).document)
    const derived = StructModelStore.from(document).derive()
    const stripped: AnalysisModel = {
      ...derived.model,
      elements: derived.model.elements.map((element) => {
        const props: Record<string, unknown> = { ...element.props }
        delete props['nu']
        delete props['Asv']
        delete props['Asw']
        return { ...element, props }
      }),
    }
    const restoredHash = hashAnalysisModel(stripped)
    t.diagnostic(
      `${workspace}: 去掉 nu/Asu/Asv 后 inputHash=${restoredHash}（旧值 ${oldHash}）` +
        '——不再相等是预期的：v6 同时把截面特性改为按形状注册表计算（props 不再有 b/h）。',
    )
    // 这条断言原本用来证明"派生改动只有这三个键"。引入形状注册表（v6）后该前提不再成立：
    // 截面特性来源、J 的公式、props 的键集合都变了，哈希不可能回到 v5 之前的值。
    // 现在它守的是**另一件事**：哈希对 props 的增删敏感（去掉三个键必须改变哈希），
    // 否则 `inputHash` 就漏覆盖了 As/ν 这些直接影响刚度的量。
    assert.notEqual(
      restoredHash,
      hashAnalysisModel(derived.model),
      `${workspace}: 去掉 nu/Asu/Asv 必须改变 inputHash——否则哈希漏覆盖了剪切面积与泊松比`,
    )
  }
})
