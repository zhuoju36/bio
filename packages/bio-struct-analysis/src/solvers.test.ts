import assert from 'node:assert/strict'
import { primaryAnalysisTypeOf } from './solver.ts'
import { test } from 'node:test'

import type { AnalysisType } from './document.ts'
import type { AnalysisCase } from './model.ts'
import type { AnalysisModel } from './model.ts'
import { hashAnalysisModel } from './solver.ts'
import type { StructSolverService } from './solver.ts'
import { StructSolverRegistryImpl } from './solvers.ts'

/**
 * 测试替身：只满足 `StructSolverService` 的读取字段。
 *
 * `solve` 一旦被调用就抛错——`pick` 只做匹配，不该触碰求解器实现，
 * 更不该加载 wasm。断言在这里是安全的：本文件测的就是"选谁"，
 * 任何求解动作都说明匹配逻辑越界了。
 */
function solver(
  solverId: string,
  supportedTypes: readonly string[],
  supportedAnalysisTypes?: readonly AnalysisType[],
): StructSolverService {
  return {
    solverId,
    solverVersion: '0.0.0-test',
    supportedTypes,
    // 不传就**不声明**：契约规定缺省只支持 linear，不是"支持全部"。
    ...(supportedAnalysisTypes === undefined ? {} : { supportedAnalysisTypes }),
    solve: async () => {
      throw new Error(`pick 不应调用 solve（${solverId}）`)
    },
  }
}

/** 只按单元类型 / 分析类型构造模型：pick 只看这两样东西。 */
/** 一条按求解能力类型构造的 IR 工况（v4：类型在工况上，ADR-0024 §1）。 */
function analysisCaseOf(
  analysisType: AnalysisType,
  overrides: Record<string, unknown> = {},
): AnalysisCase {
  switch (analysisType) {
    case 'linear':
      return { name: '工况', type: 'linear-static', spec: { type: 'linear-static' } } as AnalysisCase
    case 'modal':
      return {
        name: '工况',
        type: 'modal',
        spec: {
          type: 'modal',
          numModes: 10,
          massSource: 'dead',
          method: 'eigen',
          ...overrides,
        },
      } as AnalysisCase
    case 'buckling':
      return {
        name: '工况',
        type: 'buckling',
        spec: { type: 'buckling', numModes: 10, referenceCase: '恒载', ...overrides },
      } as AnalysisCase
    case 'arc-length':
    case 'nonlinear-static':
    case 'p-delta':
    case 'pushover':
      return {
        name: '工况',
        type: 'nonlinear-static',
        spec: {
          type: 'nonlinear-static',
          numSteps: 10,
          tolerance: 1e-6,
          maxIterations: 20,
          loadApplication: 'full',
          ...(analysisType === 'nonlinear-static' ? {} : { solution: analysisType }),
          ...(analysisType === 'arc-length'
            ? {
                arcLength: {
                  steps: 100,
                  maxIterations: 50,
                  tolerance: 1e-8,
                  firstLambda: 0.1,
                },
              }
            : {}),
          ...overrides,
        },
      } as AnalysisCase
    case 'response-spectrum':
    case 'time-history':
      // 这两类的依赖图 / 参数不适合用来测 solver 选择；真要测由各自专项用例覆盖。
      throw new Error(`modelOfTypes 不支持 ${analysisType}`)
  }
}

function modelOfTypes(
  types: readonly string[],
  analysisType?: AnalysisType,
  specOverrides: Record<string, unknown> = {},
): AnalysisModel {
  return {
    dofs: 3,
    nodes: [
      { id: 1, coords: [0, 0, 0] },
      { id: 2, coords: [1, 0, 0] },
    ],
    elements: types.map((type, index) => ({ id: index + 1, type, nodes: [1, 2] })),
    ...(analysisType === undefined
      ? {}
      : { cases: [analysisCaseOf(analysisType, specOverrides)] }),
  }
}

function registryWith(...solvers: readonly StructSolverService[]): StructSolverRegistryImpl {
  const registry = new StructSolverRegistryImpl()
  for (const item of solvers) registry.register(item)
  return registry
}

function solverIds(solvers: readonly StructSolverService[]): string[] {
  return solvers.map((item) => item.solverId)
}

test('pick：唯一候选被选中', () => {
  const femrs = solver('femrs', ['frame3d'])
  const yjk = solver('yjk', ['shell4'])
  const result = registryWith(femrs, yjk).pick(modelOfTypes(['frame3d']))

  assert.equal(result.ok, true)
  if (!result.ok) return
  assert.equal(result.solver.solverId, 'femrs')
})

test('pick：候选多个时报 ambiguous，列出候选且不返回求解器', () => {
  const result = registryWith(
    solver('femrs', ['frame3d']),
    solver('yjk', ['frame3d']),
  ).pick(modelOfTypes(['frame3d']))

  assert.equal(result.ok, false)
  if (result.ok) return
  assert.equal(result.reason, 'ambiguous')
  assert.deepEqual(result.candidates, ['femrs', 'yjk'])
  assert.match(result.message, /femrs/)
  assert.match(result.message, /yjk/)
  assert.match(result.message, /preferredId/)
  // 失败结果里没有 solver 字段：调用方不能"拿到一个继续算"。
  assert.equal('solver' in result, false)
})

test('pick：候选多个时即使第一个登记的实现能算，也不按登记顺序自动选中', () => {
  // 先登记的 femrs 单独也能算；若实现里取 candidates[0]，这里会被误选。
  const result = registryWith(
    solver('femrs', ['frame3d']),
    solver('yjk', ['frame3d']),
  ).pick(modelOfTypes(['frame3d']), undefined)

  assert.equal(result.ok, false)
  if (result.ok) return
  assert.equal(result.reason, 'ambiguous')
})

test('pick：no-solver 的消息列出模型所需类型与每个已登记求解器支持的类型', () => {
  const result = registryWith(
    solver('femrs', ['frame3d']),
    solver('yjk', ['shell4']),
  ).pick(modelOfTypes(['frame3d', 'shell4']))

  assert.equal(result.ok, false)
  if (result.ok) return
  assert.equal(result.reason, 'no-solver')
  assert.match(result.message, /模型需要单元类型 \[frame3d、shell4\]/)
  assert.match(result.message, /femrs 支持 \[frame3d\]/)
  assert.match(result.message, /yjk 支持 \[shell4\]/)
  assert.equal(result.candidates, undefined)
})

test('pick：空注册表报 no-solver，并说明当前没有注册任何求解器', () => {
  const result = registryWith().pick(modelOfTypes(['frame3d']))

  assert.equal(result.ok, false)
  if (result.ok) return
  assert.equal(result.reason, 'no-solver')
  assert.match(result.message, /frame3d/)
  assert.match(result.message, /没有注册任何求解器/)
})

test('pick：只有支持全部所需类型的求解器才入选', () => {
  const frameOnly = solver('frame-only', ['frame3d'])
  const shellOnly = solver('shell-only', ['shell4'])
  const both = solver('both', ['frame3d', 'shell4'])

  const result = registryWith(frameOnly, shellOnly, both).pick(
    modelOfTypes(['frame3d', 'shell4']),
  )

  assert.equal(result.ok, true)
  if (!result.ok) return
  assert.equal(result.solver.solverId, 'both')
})

test('pick：部分支持的求解器不入选（只剩 no-solver）', () => {
  const result = registryWith(
    solver('frame-only', ['frame3d']),
    solver('shell-only', ['shell4']),
  ).pick(modelOfTypes(['frame3d', 'shell4']))

  assert.equal(result.ok, false)
  if (result.ok) return
  assert.equal(result.reason, 'no-solver')
  assert.match(result.message, /frame-only 支持 \[frame3d\]/)
  assert.match(result.message, /shell-only 支持 \[shell4\]/)
})

test('pick：preferredId 命中时直接返回它（即使存在多个候选）', () => {
  const yjk = solver('yjk', ['frame3d'])
  const result = registryWith(solver('femrs', ['frame3d']), yjk).pick(
    modelOfTypes(['frame3d']),
    { preferredId: 'yjk' },
  )

  assert.equal(result.ok, true)
  if (!result.ok) return
  assert.equal(result.solver, yjk)
})

test('pick：preferredId 存在但不支持模型时报 preferred-unsupported，并说明缺哪些类型', () => {
  const result = registryWith(
    solver('femrs', ['frame3d']),
    solver('yjk', ['frame3d', 'shell4']),
  ).pick(modelOfTypes(['frame3d', 'shell4']), { preferredId: 'femrs' })

  assert.equal(result.ok, false)
  if (result.ok) return
  assert.equal(result.reason, 'preferred-unsupported')
  assert.match(result.message, /femrs/)
  assert.match(result.message, /shell4/)
  assert.match(result.message, /femrs 支持 \[frame3d\]/)
  // 其他能算的实现作为可操作的换选建议给出，但不会被自动选中。
  assert.deepEqual(result.candidates, ['yjk'])
})

test('pick：preferred-unsupported 的 candidates 只列能算这个模型的求解器', () => {
  // 第三个实现只支持 shell4，算不了 frame3d + shell4，不能出现在换选建议里。
  const result = registryWith(
    solver('femrs', ['frame3d']),
    solver('yjk', ['frame3d', 'shell4']),
    solver('shell-only', ['shell4']),
  ).pick(modelOfTypes(['frame3d', 'shell4']), { preferredId: 'femrs' })

  assert.equal(result.ok, false)
  if (result.ok) return
  assert.equal(result.reason, 'preferred-unsupported')
  assert.deepEqual(result.candidates, ['yjk'])
})

test('pick：preferredId 不支持且没有其他候选时也报 preferred-unsupported', () => {
  const result = registryWith(solver('femrs', ['frame3d'])).pick(
    modelOfTypes(['frame3d', 'shell4']),
    { preferredId: 'femrs' },
  )

  assert.equal(result.ok, false)
  if (result.ok) return
  assert.equal(result.reason, 'preferred-unsupported')
  assert.match(result.message, /没有其他求解器能算这个模型/)
  assert.equal(result.candidates, undefined)
})

test('pick：preferredId 不存在报 unknown-preferred，与缺类型可区分', () => {
  const result = registryWith(solver('femrs', ['frame3d'])).pick(
    modelOfTypes(['frame3d']),
    { preferredId: 'yjk' },
  )

  assert.equal(result.ok, false)
  if (result.ok) return
  assert.equal(result.reason, 'unknown-preferred')
  // 与"求解器存在但缺类型"（preferred-unsupported）必须能机器区分。
  assert.notEqual(result.reason, 'preferred-unsupported')
  assert.match(result.message, /yjk/)
  assert.match(result.message, /femrs/)
  assert.deepEqual(result.candidates, ['femrs'])
})

test('pick：preferredId 不存在且注册表为空时报 unknown-preferred', () => {
  const result = registryWith().pick(modelOfTypes(['frame3d']), { preferredId: 'yjk' })

  assert.equal(result.ok, false)
  if (result.ok) return
  assert.equal(result.reason, 'unknown-preferred')
  assert.match(result.message, /没有注册任何求解器/)
  assert.equal(result.candidates, undefined)
})

test('pick：模型没有单元时按空类型集匹配（单求解器直接命中）', () => {
  const femrs = solver('femrs', [])
  const result = registryWith(femrs).pick(modelOfTypes([]))

  assert.equal(result.ok, true)
  if (!result.ok) return
  assert.equal(result.solver, femrs)
})

test('pick：模型没有单元且候选多个时报 ambiguous', () => {
  const result = registryWith(
    solver('femrs', ['frame3d']),
    solver('yjk', ['shell4']),
  ).pick(modelOfTypes([]))

  assert.equal(result.ok, false)
  if (result.ok) return
  assert.equal(result.reason, 'ambiguous')
  assert.deepEqual(result.candidates, ['femrs', 'yjk'])
})

test('register：重名直接抛错，且原实现不被替换', () => {
  const original = solver('femrs', ['frame3d'])
  const replacement = solver('femrs', ['shell4'])
  const registry = registryWith(original)

  assert.throws(() => registry.register(replacement), /求解器已登记: femrs/)
  assert.equal(registry.get('femrs'), original)
  assert.deepEqual(solverIds(registry.list()), ['femrs'])
})

test('注销幂等：重复释放不抛错，且只移除一次', () => {
  const registry = registryWith(solver('femrs', ['frame3d']))
  const handle = registry.register(solver('yjk', ['shell4']))

  handle()
  handle.dispose()

  assert.equal(registry.get('yjk'), undefined)
  assert.deepEqual(solverIds(registry.list()), ['femrs'])
})

test('注销后重登记同 id 生效', () => {
  const first = solver('femrs', ['frame3d'])
  const second = solver('femrs', ['frame3d', 'shell4'])
  const registry = new StructSolverRegistryImpl()
  const handle = registry.register(first)

  handle.dispose()
  registry.register(second)

  assert.equal(registry.get('femrs'), second)
  assert.deepEqual(solverIds(registry.list()), ['femrs'])
})

test('注销幂等、注销后可重登记，重放旧句柄不影响新实现', () => {
  const registry = new StructSolverRegistryImpl()
  const oldHandle = registry.register(solver('femrs', ['frame3d']))
  oldHandle.dispose()

  const replacement = solver('femrs', ['frame3d', 'shell4'])
  registry.register(replacement)

  // 验证的是可观察契约：旧句柄重复释放（幂等）后，重登记的新实现仍可用。
  // 实现里的身份判断在当前公开 API 下不可达（见 register 注释），
  // 本测试并不单独证明它——改坏那一行也不会红。
  oldHandle()
  oldHandle.dispose()

  assert.equal(registry.get('femrs'), replacement)
  assert.deepEqual(solverIds(registry.list()), ['femrs'])
})

test('list：保持登记顺序，注销后重登记排到末尾', () => {
  const registry = new StructSolverRegistryImpl()
  registry.register(solver('femrs', ['frame3d']))
  registry.register(solver('yjk', ['frame3d']))
  const openSeesHandle = registry.register(solver('opensees', ['frame3d']))

  assert.deepEqual(solverIds(registry.list()), ['femrs', 'yjk', 'opensees'])

  openSeesHandle.dispose()
  assert.deepEqual(solverIds(registry.list()), ['femrs', 'yjk'])

  registry.register(solver('opensees', ['frame3d']))
  assert.deepEqual(solverIds(registry.list()), ['femrs', 'yjk', 'opensees'])
})

// ── 分析类型匹配 ──────────────────────────────────────────────

test('pick：只支持 linear 的求解器不会入选 modal 模型（no-solver，消息含 modal）', () => {
  // 未声明 supportedAnalysisTypes 的求解器按契约只支持 linear。
  const result = registryWith(solver('femrs', ['frame3d'])).pick(
    modelOfTypes(['frame3d'], 'modal'),
  )

  assert.equal(result.ok, false)
  if (result.ok) return
  assert.equal(result.reason, 'no-solver')
  assert.match(result.message, /modal/)
  assert.match(result.message, /需要支持 modal 的求解器/)
  assert.match(result.message, /分析类型 \[linear\]/)
  assert.equal(result.candidates, undefined)
})

test('pick：声明支持 modal 的求解器才会被选中', () => {
  const staticOnly = solver('static', ['frame3d'])
  const modalCapable = solver('modal-capable', ['frame3d'], ['linear', 'modal'])

  const result = registryWith(staticOnly, modalCapable).pick(
    modelOfTypes(['frame3d'], 'modal'),
  )

  assert.equal(result.ok, true)
  if (!result.ok) return
  assert.equal(result.solver.solverId, 'modal-capable')
})

test('pick：两个求解器都支持 modal 时报 ambiguous（仍不按登记顺序取第一个）', () => {
  const result = registryWith(
    solver('a', ['frame3d'], ['linear', 'modal']),
    solver('b', ['frame3d'], ['linear', 'modal']),
  ).pick(modelOfTypes(['frame3d'], 'modal'))

  assert.equal(result.ok, false)
  if (result.ok) return
  assert.equal(result.reason, 'ambiguous')
  assert.deepEqual(result.candidates, ['a', 'b'])
})

test('pick：只声明 modal 的求解器不能算 linear 模型（声明即全集，不做超集推断）', () => {
  const result = registryWith(
    solver('modal-only', ['frame3d'], ['modal']),
  ).pick(modelOfTypes(['frame3d']))

  assert.equal(result.ok, false)
  if (result.ok) return
  assert.equal(result.reason, 'no-solver')
  assert.match(result.message, /分析类型 linear/)
})

test('pick：preferredId 只支持 linear 却被要求算 modal → preferred-unsupported', () => {
  const result = registryWith(
    solver('femrs', ['frame3d']),
    solver('modal-capable', ['frame3d'], ['linear', 'modal']),
  ).pick(modelOfTypes(['frame3d'], 'modal'), { preferredId: 'femrs' })

  assert.equal(result.ok, false)
  if (result.ok) return
  assert.equal(result.reason, 'preferred-unsupported')
  assert.match(result.message, /不支持分析类型 modal/)
  assert.match(result.message, /femrs 支持 \[frame3d\]，分析类型 \[linear\]/)
  // 求解器存在、类型也够，只是分析类型不够：不能说成"缺类型"。
  assert.doesNotMatch(result.message, /不支持模型用到的类型/)
  assert.deepEqual(result.candidates, ['modal-capable'])
})

test('pick：preferredId 支持 modal 时直接命中（即使还有别的候选）', () => {
  const preferred = solver('femrs', ['frame3d'], ['linear', 'modal'])
  const result = registryWith(
    preferred,
    solver('modal-capable', ['frame3d'], ['linear', 'modal']),
  ).pick(modelOfTypes(['frame3d'], 'modal'), { preferredId: 'femrs' })

  assert.equal(result.ok, true)
  if (!result.ok) return
  assert.equal(result.solver, preferred)
})

test('pick：屈曲模型同样按分析类型筛选', () => {
  const result = registryWith(
    solver('femrs', ['frame3d'], ['linear', 'buckling']),
  ).pick(modelOfTypes(['frame3d'], 'buckling'))

  assert.equal(result.ok, true)
  if (!result.ok) return
  assert.equal(result.solver.solverId, 'femrs')
})

test('primaryAnalysisTypeOf：被反应谱引用的模态工况不算"主导"——依赖边不是混合分析', () => {
  const modal: AnalysisCase = {
    name: '模态',
    type: 'modal',
    spec: { type: 'modal', numModes: 3, massSource: 'dead', method: 'eigen' },
  }
  const spectrum: AnalysisCase = {
    name: '反应谱',
    type: 'response-spectrum',
    spec: {
      type: 'response-spectrum',
      modalCase: '模态',
      combination: 'srss',
      damping: 0.05,
      spectrum: {
        kind: 'inline',
        valueKind: 'acceleration',
        points: [
          { period: 0.1, value: 2 },
          { period: 2, value: 0.5 },
        ],
      },
    },
  }
  const onlySpectrum = primaryAnalysisTypeOf({ ...modelOfTypes(['frame3d']), cases: [modal, spectrum] })
  assert.equal(
    onlySpectrum,
    'response-spectrum',
    '模态只是振型来源：整份文档算的是反应谱，不能因为两条工况共存就退回 linear',
  )

  // 另有一条**独立**模态工况（没被谁的 modalCase 引用）时确实是混合分析。
  const mixed = primaryAnalysisTypeOf({
    ...modelOfTypes(['frame3d']),
    cases: [modal, { ...modal, name: '独立模态' }, spectrum],
  })
  assert.equal(mixed, undefined, '独立模态 + 反应谱 = 真混合分析，没有主导类型')
})

// ── 分析类型进 inputHash ──────────────────────────────────────

test('hash：analysisType 与 numModes 都参与 inputHash', () => {
  const line = modelOfTypes(['frame3d'])
  const modal10 = modelOfTypes(['frame3d'], 'modal', { numModes: 10 })
  const modal3 = modelOfTypes(['frame3d'], 'modal', { numModes: 3 })

  assert.notEqual(hashAnalysisModel(line), hashAnalysisModel(modal10))
  assert.notEqual(hashAnalysisModel(modal10), hashAnalysisModel(modal3))
  // 同样输入必然同样哈希：结果才能稳定地绑定输入。
  assert.equal(hashAnalysisModel(modal3), hashAnalysisModel({ ...modal3 }))
})

test('pick：arc-length 模型只交给声明支持 arc-length 的求解器', () => {
  const onlyLinear = solver('static-only', ['frame3d-corotational'], ['linear', 'nonlinear-static'])
  const arc = solver('femrs', ['frame3d-corotational'], ['linear', 'nonlinear-static', 'arc-length'])
  const result = registryWith(onlyLinear, arc).pick(
    modelOfTypes(['frame3d-corotational'], 'arc-length'),
  )

  assert.equal(result.ok, true)
  if (!result.ok) return
  assert.equal(result.solver.solverId, 'femrs', 'nonlinear-static 求解器不能顶替 arc-length')
})

test('pick：没有求解器声明 arc-length → no-solver（不按 nonlinear-static 凑合算）', () => {
  const result = registryWith(
    solver('femrs', ['frame3d-corotational'], ['linear', 'nonlinear-static']),
  ).pick(modelOfTypes(['frame3d-corotational'], 'arc-length'))

  assert.equal(result.ok, false)
  if (result.ok) return
  assert.equal(result.reason, 'no-solver')
  assert.match(result.message, /arc-length/, '消息要写明缺的是 arc-length 能力')
})

test('hash：arcLength 路径参数参与 inputHash（换参数必须让旧路径过期）', () => {
  const base = modelOfTypes(['frame3d-corotational'], 'arc-length', {
    arcLength: { steps: 20, maxIterations: 50, tolerance: 1e-8, firstLambda: 0.1 },
  })
  const moreSteps = modelOfTypes(['frame3d-corotational'], 'arc-length', {
    arcLength: { steps: 40, maxIterations: 50, tolerance: 1e-8, firstLambda: 0.1 },
  })
  const otherPsi = modelOfTypes(['frame3d-corotational'], 'arc-length', {
    arcLength: { steps: 20, maxIterations: 50, tolerance: 1e-8, firstLambda: 0.05 },
  })

  assert.notEqual(hashAnalysisModel(base), hashAnalysisModel(moreSteps))
  assert.notEqual(hashAnalysisModel(base), hashAnalysisModel(otherPsi))
})
