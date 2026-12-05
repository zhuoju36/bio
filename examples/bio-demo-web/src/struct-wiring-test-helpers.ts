/**
 * 结构界面接线测试的共用夹具。
 *
 * 只在**测试**里用：把"真机工作台"和"没有求解器时的假服务"各造一份，
 * 让服务端快照、事件桥、客户端渲染三组用例不必各复制一段装配代码。
 *
 * 真机部分需要 femrs 的 WASM 产物（构建物、不入库）：找不到时由用例自己跳过，
 * 而不是把"没跑"伪装成"通过"。
 */

import { existsSync } from 'node:fs'
import { dirname, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

import {
  CheckRegistry,
  LibraryRegistryImpl,
  MetricRegistry,
  StructSpecializationRegistry,
  StructSolverRegistryImpl,
} from '@building-in-one/bio-struct-analysis'
import type { CheckResult, CheckSpec, ProjectDocumentV8 } from '@building-in-one/bio-struct-analysis'
import type {
  AnalysisRun,
  StructAnalysisService,
  StructDocumentChangedPayload,
} from '@building-in-one/bio-plugin-struct-workbench'
import { StructWorkbench } from '@building-in-one/bio-plugin-struct-workbench'
import { FemrsSolver, createNodeLoader } from '@building-in-one/bio-struct-solver-femrs'

import { buildWorkspace } from './model.ts'

const HERE = dirname(fileURLToPath(import.meta.url))

/**
 * femrs 产物：环境变量优先，其次按仓库相对位置探测。
 *
 * 与 `src/assembly.test.ts` 同规则：显式指定却找不到 → 直接失败（悄悄跳过会让
 * "我明明指定了模块"变成没有测试）；没给且探测不到 → 跳过。
 */
const ENV_MODULE = process.env['FEMRS_MODULE']
const ENV_MODULE_PATH =
  ENV_MODULE === undefined || ENV_MODULE === ''
    ? undefined
    : resolve(process.cwd(), ENV_MODULE)
if (ENV_MODULE_PATH !== undefined && !existsSync(ENV_MODULE_PATH)) {
  throw new Error(`FEMRS_MODULE 指向的 femrs 产物不存在: ${ENV_MODULE_PATH}`)
}

const CANDIDATES = [
  ...(ENV_MODULE_PATH === undefined ? [] : [ENV_MODULE_PATH]),
  resolve(HERE, '../../../../../fem-rs/crates/fem-wasm/pkg/femrs.js'),
  resolve(process.cwd(), 'fem-rs/crates/fem-wasm/pkg/femrs.js'),
  resolve(process.cwd(), '../fem-rs/crates/fem-wasm/pkg/femrs.js'),
]

/** 真机求解可用的 femrs 模块路径；`undefined` = 未找到（用例跳过）。 */
export const FEMRS_PATH = CANDIDATES.find((candidate) => existsSync(candidate))

/** 跳过原因（`node:test` 的 `skip` 选项）。 */
export const FEMRS_SKIP =
  FEMRS_PATH === undefined
    ? '未找到 femrs 的 WASM 产物（先在其仓库执行 wasm-bindgen，或设 FEMRS_MODULE）'
    : false

/** 造一个真实编排 + 真实 femrs 内核的工作台（不需要 cordis）。 */
export function createTestWorkbench(
  modulePath: string,
  hooks: {
    readonly emitDocumentChanged?: (payload: StructDocumentChangedPayload) => void
    readonly emitResultChanged?: (run: AnalysisRun) => void
  } = {},
): StructWorkbench {
  const solvers = new StructSolverRegistryImpl()
  solvers.register(new FemrsSolver({ load: createNodeLoader({ modulePath }) }))
  return new StructWorkbench({
    solvers,
    specializations: new StructSpecializationRegistry(),
    metrics: new MetricRegistry(),
    checks: new CheckRegistry(),
    libraries: new LibraryRegistryImpl(),
    emitDocumentChanged: hooks.emitDocumentChanged ?? (() => {}),
    emitResultChanged: hooks.emitResultChanged ?? (() => {}),
  })
}

/** 门式刚架的演示文档：快照/渲染用例的输入（不需要求解器）。 */
export function portalFrameDocument(): ProjectDocumentV8 {
  return buildWorkspace('portal-frame').document
}

/**
 * 一份**刻意混入 `Float64Array`** 的结果。
 *
 * 数值取工程上可读的量级（恒载平动 0.075 mm = 7.5e-5 m），让序列化用例
 * 能同时检查"数值没被改"与"数组变成了普通数组"。
 */
export function sampleRun(overrides: Partial<AnalysisRun> = {}): AnalysisRun {
  return {
    solverId: 'stub-solver',
    inputHash: '0123abcd',
    dofs: 6,
    derivedFingerprint: 'stub-fingerprint',
    result: {
      cases: {
        恒载: {
          kind: 'static',
          result: {
            displacements: new Float64Array([0.000075, 0, 0, 0, 0, 0.00076]),
            reactions: new Float64Array([0, 0, 90000, 0, 0, 12000]),
          },
        },
      },
      combinations: {},
      statuses: {},
      problems: {},
      provenance: {
        solverId: 'stub-solver',
        solverVersion: '0.0.0',
        inputHash: 'fedcba98',
        elementTypes: ['frame3d'],
        timestamp: '2026-01-01T00:00:00.000Z',
        standards: ['GB50009-2012'],
      },
    },
    elapsedMs: 1.5,
    ranAt: '2026-01-01T00:00:01.000Z',
    ...overrides,
  }
}

/** 一条可序列化的验算规格；`evaluate` 是函数，序列化时必须被剥掉。 */
export function sampleCheckSpec(): CheckSpec {
  return {
    id: 'gb50011-2010.5.5.1',
    label: '多高层层间位移角限值',
    code: 'GB 50011-2010',
    codeVersion: '2016 修订版',
    requiresMetrics: ['story-drift'],
    evaluate: () => [],
  }
}

/** 一条三态判据。 */
export function sampleCheckResult(): CheckResult {
  return {
    checkId: 'gb50011-2010.5.5.1',
    verdict: 'pass',
    criterion: '框架结构层间位移角 ≤ 1/550',
    demand: 0.0012,
    capacity: 1 / 550,
    unit: 'rad',
    target: { kind: 'group', id: 30 },
    caseName: '恒载',
    inputs: { inputHash: '0123abcd' },
    codeVersion: '2016 修订版',
  }
}

/**
 * 一个不依赖求解器的编排服务替身。
 *
 * 默认行为是"尚未打开文档、没有结果"；用例只覆盖自己关心的那一两个方法，
 * 其余保持可诊断的默认值（调用即抛错，避免"忘了 mock 却静默返回 undefined"）。
 */
export function fakeAnalysisService(
  overrides: Partial<StructAnalysisService> = {},
): StructAnalysisService {
  const unused = (name: string) => (): never => {
    throw new Error(`测试夹具未实现 ${name}()`)
  }
  const base: StructAnalysisService = {
    open: unused('open'),
    // 服务面新增"分析禁令"查询：替身不打开文档，按"未打开 → false"语义给值。
    analysisBlocked: () => false,
    document: () => {
      throw new Error('还没有打开项目文档：请先调用 open()。')
    },
    // 只读派生出口：替身不打开文档，按"未打开"语义返回 undefined 即可。
    derivedModel: () => undefined,
    check: unused('check'),
    documentIssues: unused('documentIssues'),
    run: async () => {
      throw new Error('测试夹具未实现 run()')
    },
    result: () => undefined,
    // P9：worker 求解结果回主线程后由它登记。替身不持有文档，调用即抛。
    adoptRun: unused('adoptRun'),
    // P3：删除单条工况结果（不是文档编辑）。替身不打开文档，调用即抛。
    deleteCaseResults: unused('deleteCaseResults'),
    // P73：清空全部结果缓存（解锁模型时）。替身不打开文档，调用即抛。
    clearResults: unused('clearResults'),
    stale: false,
    checkSpecs: () => [],
    runChecks: () => [],
    importMaterial: unused('importMaterial'),
    importSection: unused('importSection'),
    // 服务面新增自动组合生成：本替身不涉及，保持"调用即抛错"的可诊断默认值。
    combinationGenerators: () => [],
    generateCombinations: unused('generateCombinations'),
    edit: unused('edit'),
  }
  return { ...base, ...overrides }
}
