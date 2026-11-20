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
} from '@zhuoju36/bio-struct-analysis'
import type { SolveResult } from '@zhuoju36/bio-struct-analysis'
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
    () => loadProjectDocument({ ...buildWorkspace('portal-frame').document, formatVersion: 3 }),
    (error: unknown) => {
      assert.ok(error instanceof Error)
      assert.match(error.message, /format-version-unsupported/)
      assert.match(error.message, /支持 2/)
      assert.match(error.message, /1（读取时自动升级到 2）/)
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
      assert.match(error.message, /自动升级到 2 失败/)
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
 * 迁移前基准（集成分支实测，真机 femrs）。
 *
 * 数值必须**逐位一致**：装配迁移只换入口（`ctx.struct.solve` 曾经存在、T7c 已删除 →
 * `ctx.structAnalysis`），不该改变任何一牛顿或一毫米；`inputHash` 也一并锁住，
 * 防止 IR 悄悄变化。
 */
const BASELINES = [
  {
    workspace: 'portal-frame',
    inputHash: 'be023790',
    migratedFrom: undefined,
    cases: {
      恒载: { maxU: 1.015246e-3, sumRz: 60_000, sumRx: 0 },
      风载: { maxU: 1.599975e-3, sumRz: 0, sumRx: -30_000 },
      基本组合: { maxU: 2.246042e-3, sumRz: 72_000, sumRx: -42_000 },
    },
  },
  {
    workspace: 'cantilever',
    inputHash: 'ae985e2c',
    migratedFrom: undefined,
    cases: {
      端部荷载: { maxU: 8.888889e-3, sumRz: 20_000, sumRx: 0 },
    },
  },
  {
    // 旧版文档：实体编号与 v2 悬臂梁一致，所以升级后派生出的 IR 逐字节相同——
    // 连 inputHash 都必须相同；响应额外带 migratedFrom=1。
    workspace: 'cantilever-v1',
    inputHash: 'ae985e2c',
    migratedFrom: 1,
    cases: {
      端部荷载: { maxU: 8.888889e-3, sumRz: 20_000, sumRx: 0 },
    },
  },
] as const

test('真机：两个演示工作区与 v1 升级文档经工作台求解，数值与迁移前基准一致', { skip: SKIP }, async (t) => {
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
  assert.ok(close(actual.maxU, 8.888889e-3, 'displacement'))
  assert.ok(close(actual.sumRz, 20_000, 'reaction'))
})
