import assert from 'node:assert/strict'
import { existsSync } from 'node:fs'
import { dirname, resolve } from 'node:path'
import { test } from 'node:test'
import { fileURLToPath } from 'node:url'

import {
  CheckRegistry,
  FORMAT_VERSION,
  LibraryRegistryImpl,
  MetricRegistry,
  StructSpecializationRegistry,
  StructSolverRegistryImpl,
  hashAnalysisModel,
} from '@zhuoju36/bio-struct-analysis'
import type { AnalysisModel, SolveResult } from '@zhuoju36/bio-struct-analysis'
import { StructModelStore } from '@zhuoju36/bio-struct-model'
import { StructWorkbench } from '@zhuoju36/bio-plugin-struct-workbench'
import { FemrsSolver, createNodeLoader } from '@zhuoju36/bio-struct-solver-femrs'

import { LEGACY_CANTILEVER_V1, loadProjectDocument } from './document.ts'
import { buildWorkspace, listWorkspaces } from './model.ts'
import { solveRequest } from './solve.ts'
import type { SolveResponse } from './solve.ts'

/**
 * 装配链路测试：**版本门** + 真机 femrs 求解。
 *
 * 这里覆盖的不是迁移函数的返回值（那在 `bio-struct-analysis` 里），
 * 而是本演示真正走的路径：
 *
 * ```
 * 原始文档（v1 / v2）→ loadProjectDocument → ctx.structAnalysis.open → run → 响应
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
  resolve(HERE, '../../../../../femrs/crates/fem-wasm/pkg/femrs.js'),
  resolve(process.cwd(), 'femrs/crates/fem-wasm/pkg/femrs.js'),
  resolve(process.cwd(), '../femrs/crates/fem-wasm/pkg/femrs.js'),
]

const FEMRS_PATH = CANDIDATES.find((candidate) => existsSync(candidate))
const SKIP =
  FEMRS_PATH === undefined
    ? '未找到 femrs 的 WASM 产物（先在其仓库执行 wasm-bindgen，或设 FEMRS_MODULE）'
    : false

/** 用**真实的编排实现 + 真实 femrs 内核**建一个工作台（不需要 cordis）。 */
function createWorkbench(modulePath: string): StructWorkbench {
  const solvers = new StructSolverRegistryImpl()
  solvers.register(new FemrsSolver({ load: createNodeLoader({ modulePath }) }))
  return new StructWorkbench({
    solvers,
    specializations: new StructSpecializationRegistry(),
    // 编排的验算入口（checkSpecs / runChecks）要按 id 取指标、按注册顺序跑条文；
    // 本测试不跑验算，但装配根的两个注册表仍是必需依赖（缺件应在装配期就报）。
    metrics: new MetricRegistry(),
    checks: new CheckRegistry(),
    // 材料/截面库注册表也是装配根的必需依赖（ADR-0019）：本测试不导入库，
    // 但"缺件应在装配期就报"与上面两个注册表同理，给一个空表而不是省略。
    libraries: new LibraryRegistryImpl(),
    emitDocumentChanged: () => {},
    emitResultChanged: () => {},
  })
}

/** 工作台缓存的最近结果；拿不到就说明求解没成功（测试里直接失败）。 */
function lastResult(workbench: StructWorkbench): SolveResult {
  const run = workbench.result()
  if (run === undefined) throw new Error('工作台没有可用结果：求解失败了？')
  return run.result
}

/** 一个工况的位移分量最大值与反力分量和（与 /tmp 基准脚本同一口径）。 */
function summarize(result: SolveResult, name: string): {
  maxU: number
  sumRx: number
  sumRz: number
} {
  const caseResult = result.cases[name]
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

/** 位移按绝对值比（基准只记到 6 位有效数字）；反力按相对误差比。 */
function close(actual: number, expected: number, kind: 'displacement' | 'reaction'): boolean {
  if (kind === 'displacement') return Math.abs(actual - expected) <= 1e-9
  return Math.abs(actual - expected) <= 1e-6 * Math.max(1, Math.abs(expected))
}

/* ─────────────────────────── 版本门（无需 femrs） ─────────────────────────── */

test('版本门：v2 文档直接打开，不带 migratedFrom', () => {
  const workspace = buildWorkspace('portal-frame')
  const loaded = loadProjectDocument(workspace.document)

  assert.equal(loaded.document.formatVersion, FORMAT_VERSION)
  assert.equal(loaded.migratedFrom, undefined, 'v2 文档没有"已升级"这回事')
})

test('版本门：v1 fixture 升级为 v2，返回 migratedFrom=1 且不丢荷载', () => {
  const raw = LEGACY_CANTILEVER_V1 as Record<string, unknown>
  assert.equal(raw['formatVersion'], 1)
  assert.equal('patterns' in raw, false, 'v1 夹具本身不应带 patterns（否则迁移应拒绝）')

  const loaded = loadProjectDocument(LEGACY_CANTILEVER_V1)

  assert.equal(loaded.migratedFrom, 1)
  assert.equal(loaded.document.formatVersion, FORMAT_VERSION)
  // 迁移规则（ADR-0020 §五）：每个工况生成同名样式，工况以 factor 1 引用。
  assert.equal(loaded.document.patterns.length, 1)
  assert.equal(loaded.document.patterns[0]?.name, '端部荷载')
  assert.deepEqual(loaded.document.loadCases[0]?.patterns, [
    { patternId: loaded.document.patterns[0]?.id, factor: 1 },
  ])
  // 样式 id 从 v1 的 nextId=13 续号，迁移后前移。
  assert.equal(loaded.document.patterns[0]?.id, 13)
  assert.equal(loaded.document.nextId, 14)
})

test('版本门：不支持的版本显式失败并说明支持范围', () => {
  assert.throws(
    // 3 是当前受支持版本：用一个必然不支持的版本号验版本门。
    () => loadProjectDocument({ ...buildWorkspace('portal-frame').document, formatVersion: 4 }),
    (error: unknown) => {
      assert.ok(error instanceof Error)
      assert.match(error.message, /format-version-unsupported/)
      assert.match(error.message, /支持 3/)
      assert.match(error.message, /1（读取时自动升级到 3）/)
      return true
    },
  )
  assert.throws(() => loadProjectDocument(null), /document-malformed/)
})

test('版本门：v1 迁移失败时把原因带出来，而不是按空数组猜', () => {
  assert.throws(
    () => loadProjectDocument({ ...(LEGACY_CANTILEVER_V1 as object), loadCases: '不是数组' }),
    (error: unknown) => {
      assert.ok(error instanceof Error)
      assert.match(error.message, /自动升级到 3 失败/)
      assert.match(error.message, /loadCases 必须是数组/)
      return true
    },
  )
})

test('工作区列表包含旧版文档工作区（它是可点开的演示事实，不是隐藏夹具）', () => {
  const ids = listWorkspaces().map((workspace) => workspace.id)
  assert.ok(ids.includes('portal-frame'))
  assert.ok(ids.includes('cantilever'))
  assert.ok(ids.includes('cantilever-v1'))
})

/* ─────────────────────── 真机：两个演示工作区 + v1 升级 ─────────────────────── */

/**
 * **Timoshenko 时代**基准（集成分支实测，真机 femrs）。
 *
 * 为什么数值变了（内核升级后的必然连带，逐项说明）：
 *  - 内核 `Frame3D` 默认含剪切变形（φ = 12EI/(G·As·L²)，As 缺省 κ·A），
 *    位移普遍变大；
 *  - 位移变化量：portal-frame 恒载 **+5.82%**、风载 **+3.03%**、
 *    基本组合 **+3.02%**；cantilever（6 m 悬臂）端部荷载 **+0.78%**。
 *    这些增幅与剪切挠度占比同量级：悬臂是 3EI/(G·As·L²)（0.78%），
 *    门式刚架还有 4 m 柱的轴/弯剪切贡献，故更高；
 *  - **反力一个都没变**（60000/0、0/−30000、72000/−42000）：剪切变形只加柔度，
 *    不改变静力平衡。反力若变了，说明有别的错，不能跟着改基准；
 *  - `inputHash` 全部改变：派生 props 新增 `nu`/`Asu`/`Asv`（即使材料没给 ν），
 *    IR 不再是旧字节。旧值对拍见下方 "As=∞ 复现迁移前的 Euler 基准" 用例。
 *
 * **基线再更新一次（派生指纹 v20/v21）**：
 *  - v20：`WplU/WplV`（塑性截面模量，m³，几何量）进 props，供规范验算取
 *    `M_p = W_pl·f_y` 的几何因子。它**不进刚度矩阵**，求解器不读；
 *  - v21：P-Δ 参数等于缺省值（20 / 1e-6）时不再写进 IR（省略与显式缺省同哈希）。
 *  这两项都只改变 IR 的"输入标识"，**位移/反力逐位未变**——若数值也变了，
 *  说明改动动了物理，应查错而不是改基准。下面三个 inputHash 是 v21 实测值。
 */
const BASELINES = [
  {
    workspace: 'portal-frame',
    inputHash: 'c28aa44e',
    migratedFrom: undefined,
    cases: {
      恒载: { maxU: 1.0743182448e-3, sumRz: 60_000, sumRx: 0 },
      风载: { maxU: 1.6484943476e-3, sumRz: 0, sumRx: -30_000 },
      基本组合: { maxU: 2.3138597288e-3, sumRz: 72_000, sumRx: -42_000 },
    },
  },
  {
    workspace: 'cantilever',
    inputHash: '0ee938ff',
    migratedFrom: undefined,
    cases: {
      端部荷载: { maxU: 8.9582222222e-3, sumRz: 20_000, sumRx: 0 },
    },
  },
  {
    // 旧版文档：实体编号与 v2 悬臂梁一致，所以升级后派生出的 IR 逐字节相同——
    // 连 inputHash 都必须相同；响应额外带 migratedFrom=1。
    workspace: 'cantilever-v1',
    inputHash: '0ee938ff',
    migratedFrom: 1,
    cases: {
      端部荷载: { maxU: 8.9582222222e-3, sumRz: 20_000, sumRx: 0 },
    },
  },
] as const

test('真机：两个演示工作区与 v1 升级文档经工作台求解，数值与 Timoshenko 时代基准一致', { skip: SKIP }, async (t) => {
  const modulePath = FEMRS_PATH
  if (modulePath === undefined) {
    t.skip('未找到 femrs 产物')
    return
  }

  for (const baseline of BASELINES) {
    const workbench = createWorkbench(modulePath)
    const response: SolveResponse = await solveRequest(workbench, { workspace: baseline.workspace })

    assert.equal(response.document.formatVersion, FORMAT_VERSION)
    assert.equal(
      response.document.migratedFrom,
      'migratedFrom' in baseline ? baseline.migratedFrom : undefined,
      `${baseline.workspace}: 升级标记应与来源版本一致`,
    )
    if ('inputHash' in baseline) {
      assert.equal(response.inputHash, baseline.inputHash, `${baseline.workspace}: inputHash 变了说明 IR 变了`)
    }
    assert.ok(Number.isFinite(response.elapsedMs) && response.elapsedMs >= 0)

    for (const [name, expected] of Object.entries(baseline.cases)) {
      const actual = summarize(lastResult(workbench), name)
      t.diagnostic(
        `${baseline.workspace}/${name}: max|u|=${actual.maxU.toExponential(6)} ` +
          `ΣRz=${actual.sumRz.toFixed(3)} ΣRx=${actual.sumRx.toFixed(3)}`,
      )
      assert.ok(
        close(actual.maxU, expected.maxU, 'displacement'),
        `${baseline.workspace}/${name}: max|u| 期望 ${expected.maxU}，实际 ${actual.maxU}`,
      )
      assert.ok(
        close(actual.sumRz, expected.sumRz, 'reaction'),
        `${baseline.workspace}/${name}: ΣRz 期望 ${expected.sumRz}，实际 ${actual.sumRz}`,
      )
      assert.ok(
        close(actual.sumRx, expected.sumRx, 'reaction'),
        `${baseline.workspace}/${name}: ΣRx 期望 ${expected.sumRx}，实际 ${actual.sumRx}`,
      )
    }

    // 响应里的数组必须与工作台缓存的结果同源（不是另一份派生）。
    assert.equal(workbench.result()?.inputHash, response.inputHash)
  }
})

test('真机：请求体直接提交 v1 文档，响应带 migratedFrom=1 且算得出结果', { skip: SKIP }, async (t) => {
  const modulePath = FEMRS_PATH
  if (modulePath === undefined) {
    t.skip('未找到 femrs 产物')
    return
  }

  const workbench = createWorkbench(modulePath)
  const response = await solveRequest(workbench, { document: LEGACY_CANTILEVER_V1 })

  assert.equal(response.document.formatVersion, FORMAT_VERSION)
  assert.equal(response.document.migratedFrom, 1)
  const actual = summarize(lastResult(workbench), '端部荷载')
  // Timoshenko 时代基准：v1 升级文档与 v2 文档派生 IR 逐字节相同，所以两者同值。
  assert.ok(close(actual.maxU, 8.9582222222e-3, 'displacement'))
  assert.ok(close(actual.sumRz, 20_000, 'reaction'))
})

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
    const loaded = loadProjectDocument(buildWorkspace(workspace).document)
    const derived = StructModelStore.from(loaded.document).derive()
    if (!eulerBernoulli) return derived.model
    return {
      ...derived.model,
      elements: derived.model.elements.map((element) => ({
        ...element,
        props: {
          ...element.props,
          Asu: Number.POSITIVE_INFINITY,
          Asv: Number.POSITIVE_INFINITY,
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
      const eulerCase = euler.cases[baseline.caseName]
      const timoshenkoCase = timoshenko.cases[baseline.caseName]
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
    const loaded = loadProjectDocument(buildWorkspace(workspace).document)
    const derived = StructModelStore.from(loaded.document).derive()
    const stripped: AnalysisModel = {
      ...derived.model,
      elements: derived.model.elements.map((element) => {
        const props: Record<string, unknown> = { ...element.props }
        delete props['nu']
        delete props['Asu']
        delete props['Asv']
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
