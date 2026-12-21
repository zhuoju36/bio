/**
 * 两个新增演示工作区的**数据契约**测试。
 *
 * 它们存在的意义是把 3D 视口缺的三类数据补齐并钉住：
 *
 *  - `plate`：板 / 墙（`shell4`）+ 面荷载（`SurfaceLoad`）——一次性分析；
 *  - `two-story-staged`：`staged-construction` 工况 + `deriveStages` + 线性 `runStaged`。
 *
 * 真机部分需要 femrs 的 WASM 产物（构建物、不入库）：找不到时由用例显式跳过，
 * 而不是把"没跑"伪装成"通过"。
 */

import assert from 'node:assert/strict'
import { test } from 'node:test'

import { deriveAnalysisModelV8 } from '@building-in-one/bio-struct-model'
import { staticResultOf } from '@building-in-one/bio-struct-analysis'

import { buildWorkspace, listWorkspaces } from './model.ts'
import { solveRequest } from './solve.ts'
import { buildStructSnapshot } from './struct-snapshot.ts'
import { projectStagedRun, stagedCaseNamesOf } from './staged-run-projection.ts'
import { FEMRS_PATH, FEMRS_SKIP, createTestWorkbench } from './struct-wiring-test-helpers.ts'

/** 竖向反力之和（自由度顺序是 `[uX,uY,uZ,θX,θY,θZ]`，下标 2 是 `uZ`）。 */
function sumReactionZ(reactions: ArrayLike<number> | undefined): number {
  let sum = 0
  for (let index = 0; index < (reactions?.length ?? 0); index += 6) {
    sum += reactions?.[index + 2] ?? 0
  }
  return sum
}

/** 相对误差判据（反力量级从 1e5 到 1e6，绝对容差没有意义）。 */
function closeRelative(actual: number, expected: number, tolerance: number): boolean {
  return Math.abs(actual - expected) <= tolerance * Math.max(1, Math.abs(expected))
}

/* ───────────────────────────── 工作区列表 ───────────────────────────── */

test('工作区列表包含 plate 与 two-story-staged，且 description 说明用途', () => {
  const workspaces = listWorkspaces()
  const byId = new Map(workspaces.map((workspace) => [workspace.id, workspace]))

  const plate = byId.get('plate')
  assert.ok(plate !== undefined, '列表里必须有 plate')
  assert.match(plate.description, /shell4|板/, 'plate 的 description 要说清用途')
  assert.match(plate.description, /面荷载/)

  const staged = byId.get('two-story-staged')
  assert.ok(staged !== undefined, '列表里必须有 two-story-staged')
  assert.match(staged.description, /阶段/)
  assert.match(staged.description, /runStaged/)
})

/* ─────────────────────────────── plate ─────────────────────────────── */

test('plate：派生成功，4×4 网格的 16 块板全部是 shell4', () => {
  const workspace = buildWorkspace('plate')

  // 16 块 1 m × 1 m 板 = 16 个 shell4；4×4 网格的 5×5 = 25 个结点。
  const shells = workspace.analysis.elements.filter((element) => element.type === 'shell4')
  assert.equal(shells.length, 16, '4×4 网格应派生出 16 个 shell4')
  assert.equal(workspace.analysis.nodes.length, 25, '4×4 网格应有 5×5 = 25 个结点')
  for (const shell of shells) assert.equal(shell.nodes.length, 4, 'shell4 必须是 4 结点的壳')

  // 四边简支：每个周边结点恰好一个支座（角点铰、其余只约束竖向）。
  assert.equal(workspace.analysis.restraints?.length, 16, '四边 16 个周边结点各一个支座')
  assert.deepEqual(workspace.derived.warnings, [], '该夹具不应产生派生警告')

  // 面荷载写在 `LoadPattern.loads` 里，方向是局部法向（local-w）。
  const loads = workspace.document.patterns.flatMap((pattern) => pattern.loads)
  const surfaceLoads = loads.filter((load) => load.kind === 'surface')
  assert.equal(surfaceLoads.length, 16, '16 块板各一条面荷载')
  for (const load of surfaceLoads) {
    assert.equal(load.direction, 'local-w')
    assert.equal(load.q, -10_000, 'N/m²，向下（局部 +z 向上）')
  }
})

test('plate：真机求解，反力 ΣRz = −q·A（相对 1e-9），且端力表覆盖板与边梁', { skip: FEMRS_SKIP }, async (t) => {
  const modulePath = FEMRS_PATH
  if (modulePath === undefined) {
    t.skip('未找到 femrs 产物')
    return
  }

  const workbench = createTestWorkbench(modulePath)
  const response = await solveRequest(workbench, { workspace: 'plate' })
  const entry = response.cases['面荷载']
  if (entry === undefined || entry.kind !== 'static') {
    assert.fail('应解出静力工况「面荷载」')
  }
  const solved = entry

  // 平衡：−q·A = −(−10 000 N/m²) × 16 m² = 160 000 N（反力与荷载反号）。
  const expected = 10_000 * 16
  const sumRz = sumReactionZ(solved.reactions)
  t.diagnostic(`plate：ΣRz=${sumRz.toExponential(12)} N（期望 ${expected}）`)
  assert.ok(
    closeRelative(sumRz, expected, 1e-9),
    `ΣRz=${sumRz} 应等于 −q·A=${expected}（相对误差 1e-9）`,
  )

  // 端力表：16 个 shell4（全局 24 元组）+ 16 个边梁 frame3d（局部 12 元组）。
  const endForces = solved.localEndForces
  assert.ok(endForces !== undefined, '真机求解必须导出端力表')
  assert.equal(endForces.elementIds.length, 32, '16 个壳 + 16 段边梁')
  assert.equal(endForces.values.length, 16 * 24 + 16 * 12)
  assert.equal(endForces.values.length, endForces.offsets[endForces.offsets.length - 1])
  assert.equal(endForces.offsets.length, endForces.elementIds.length + 1)
  assert.equal(endForces.bases.length, endForces.elementIds.length)
  assert.equal(endForces.types.length, endForces.elementIds.length)

  // 口径逐单元给出：壳是 global（24 元组），边梁是 local（12 元组）。
  const shellCount = endForces.types.filter((type) => type === 'shell4').length
  assert.equal(shellCount, 16)
  assert.equal(endForces.types.filter((type) => type === 'frame3d').length, 16)
  for (let index = 0; index < endForces.types.length; index += 1) {
    assert.equal(
      endForces.bases[index],
      endForces.types[index] === 'shell4' ? 'global' : 'local',
      `单元 #${endForces.elementIds[index] ?? '?'} 的端力口径应与单元类型一致`,
    )
  }
})

/* ───────────────────────── two-story-staged ───────────────────────── */

test('two-story-staged：deriveStages 得到 3 个阶段，累计活动集单调增长', () => {
  const workspace = buildWorkspace('two-story-staged')
  // v4：施工阶段是 `staged-construction` 工况的 spec.stages（没有模型级字段）。
  const stagedCase = workspace.document.loadCases.find(
    (candidate) => candidate.type === 'staged-construction',
  )
  assert.ok(stagedCase, '文档必须有 staged-construction 工况')
  const stages = stagedCase.spec.stages
  assert.equal(stages.length, 3, '文档必须有 3 个施工阶段')
  assert.deepEqual(
    stages.map((stage) => stage.name),
    ['一层施工', '二层施工', '楼面梁格与板自重'],
    '数组顺序就是施工顺序',
  )

  // v7：施工阶段在 `deriveAnalysisModelV8` 的 `stages` 上（与 runStaged 同一条派生链）。
  const derivation = deriveAnalysisModelV8(workspace.document)
  const derivedStages = derivation.stages
  assert.ok(derivedStages !== undefined, '文档必须有施工阶段')
  assert.equal(derivedStages.length, 3)

  // 阶段 k 的子 IR 是**累计活动集**（不是只含本阶段新增单元）。
  let cumulative = 0
  const growth: number[] = []
  for (const [index, stage] of derivedStages.entries()) {
    cumulative += stage.elements.length
    growth.push(cumulative)
    assert.equal(
      stage.model.elements.length,
      cumulative,
      `第 ${index + 1} 阶段子模型应包含前序全部活动单元`,
    )
    assert.equal(stage.model.dofs, workspace.analysis.dofs, '阶段子模型沿用完整模型的自由度')
    assert.equal(stage.model.nodes.length, new Set(stage.model.nodes.map((node) => node.id)).size)
  }
  assert.deepEqual(growth, [8, 20, 24], '累计活动单元：8 → 20 → 24（只增不减）')

  // 阶段 1 只有一层构件 1–8；二层（9–20）与楼面梁格（21–24）尚未激活。
  const stageOneElementIds = new Set(
    (derivedStages[0]?.model.elements ?? []).map((element) => element.id),
  )
  for (let member = 9; member <= 24; member += 1) {
    assert.equal(
      stageOneElementIds.has(member),
      false,
      `阶段 1 不得包含构件 ${member}（它属于阶段 2 / 3）`,
    )
  }
  for (let index = 1; index < growth.length; index += 1) {
    assert.ok(
      (growth[index] ?? 0) > (growth[index - 1] ?? 0),
      '每个阶段都必须新增构件（活动集严格增长）',
    )
  }
  // 最后阶段的活动集就是完整模型（阶段只增不减）。
  assert.equal(growth[growth.length - 1], workspace.analysis.elements.length)
})

test(
  'two-story-staged：线性 runStaged 成功，阶段 1 反力 = 阶段 1 荷载，活动集单调',
  { skip: FEMRS_SKIP },
  async (t) => {
    const modulePath = FEMRS_PATH
    if (modulePath === undefined) {
      t.skip('未找到 femrs 产物')
      return
    }

    const workbench = createTestWorkbench(modulePath)
    workbench.open(buildWorkspace('two-story-staged').document)
    const run = await workbench.runStaged()

    assert.equal(run.stages.length, 3, '线性阶段化应逐阶段给出结果')

    // 阶段 1：4 根一层柱顶各 −30 kN，合计 −120 kN；反力与荷载反号。
    const stageOne = run.stages[0]
    assert.ok(stageOne !== undefined)
    const stageOneRz = sumReactionZ(stageOne.cumulative.reactions)
    t.diagnostic(`阶段 1：ΣRz=${stageOneRz.toExponential(12)} N（期望 120 000）`)
    assert.ok(
      closeRelative(stageOneRz, 120_000, 1e-9),
      `阶段 1 的反力之和应等于阶段 1 荷载（120 kN），实际 ${stageOneRz}`,
    )
    // 阶段 1 只激活 8 根一层构件。
    assert.equal(stageOne.members.length, 8)
    assert.equal(stageOne.activeElements.length, 8)

    // 活动集单调增长（只增不减）。
    const sizes = run.stages.map((stage) => stage.activeElements.length)
    t.diagnostic(`累计活动单元：${sizes.join(' → ')}`)
    assert.deepEqual(sizes, [8, 20, 24])
    for (let index = 1; index < sizes.length; index += 1) {
      assert.ok((sizes[index] ?? 0) > (sizes[index - 1] ?? 0))
    }

    // 阶段 3 累计反力 = 120 kN + 120 kN + 板自重 88 259.85 N。
    const stageThree = run.stages[2]
    assert.ok(stageThree !== undefined)
    const stageThreeRz = sumReactionZ(stageThree.cumulative.reactions)
    const slabWeight = 6 * 4 * 0.15 * 2500 * 9.80665
    t.diagnostic(
      `阶段 3：ΣRz=${stageThreeRz.toExponential(12)} N（期望 ${120_000 + 120_000 + slabWeight}）`,
    )
    assert.ok(
      closeRelative(stageThreeRz, 240_000 + slabWeight, 1e-9),
      `阶段 3 累计反力应包含全部阶段荷载，实际 ${stageThreeRz}`,
    )

    // 结果页投影：每个阶段末累计量作为一条工况，默认最后阶段（完成态）。
    // 这是前端用现有结果视图消费阶段结果的口径，不能把阶段增量当成累计量。
    const projection = projectStagedRun(run, stagedCaseNamesOf(buildWorkspace('two-story-staged').document))
    assert.deepEqual(
      projection.stageNames,
      ['一层施工', '二层施工', '楼面梁格与板自重'],
    )
    assert.equal(projection.run.caseName, '楼面梁格与板自重')
    assert.equal(
      projection.run.result.statuses['三阶段施工'],
      'finished',
      '阶段容器工况也要标成完成（工况树按它显示状态）',
    )
    // 快照层：没有一次性结果时把阶段投影暴露给结果页，容器工况状态也要是 finished。
    const snapshot = buildStructSnapshot(workbench, undefined, { workspaceId: 'two-story-staged' })
    assert.deepEqual(snapshot.run?.stages, ['一层施工', '二层施工', '楼面梁格与板自重'])
    assert.equal(snapshot.run?.caseName, '楼面梁格与板自重')
    assert.deepEqual(
      Object.keys(snapshot.run?.result.cases ?? {}),
      ['一层施工', '二层施工', '楼面梁格与板自重'],
    )
    assert.equal(snapshot.run?.result.statuses?.['三阶段施工'], 'finished')
    assert.equal(snapshot.stale, false)

    for (const stage of run.stages) {
      const outcome = projection.run.result.cases[stage.name]
      assert.ok(outcome !== undefined, `投影应包含阶段「${stage.name}」`)
      assert.equal(projection.run.result.statuses[stage.name], 'finished')
      const projectedCase = staticResultOf(outcome)
      assert.ok(projectedCase !== undefined)
      assert.deepEqual(
        Array.from(projectedCase.displacements ?? []),
        Array.from(stage.cumulative.displacements),
        `阶段「${stage.name}」的投影位移必须是阶段末累计量`,
      )
      assert.deepEqual(
        Array.from(projectedCase.reactions ?? []),
        Array.from(stage.cumulative.reactions ?? []),
        `阶段「${stage.name}」的投影反力必须是阶段末累计量`,
      )
      assert.equal(
        projectedCase.localEndForces?.values.length,
        stage.cumulative.endForces?.values.length,
        `阶段「${stage.name}」的投影端力必须是阶段末累计端力`,
      )
    }
  },
)

test('projectStagedRun：把全局端力（cable 等）分流到 globalEndForces，混合时按 basis 拆分', () => {
  const mkStage = (
    name: string,
    endForces: {
      values: Float64Array
      offsets: Uint32Array
      elementIds: Uint32Array
      bases: readonly ('local' | 'global')[]
      types: readonly string[]
    },
  ) => ({
    name,
    model: { dofs: 3, nodes: [], elements: [], restraints: [], cases: [] },
    cumulative: {
      displacements: new Float64Array(6),
      reactions: new Float64Array(6),
      endForces,
    },
    result: {
      cases: {},
      combinations: {},
      provenance: {
        solverId: 'femrs',
        solverVersion: '0.3.1',
        inputHash: 'h',
        derivedFingerprint: 'f',
        kernelOps: [],
      },
      statuses: {},
      problems: {},
    },
  })

  // 1. 纯索阶段（全部 global）→ 进 globalEndForces，不误写 localEndForces
  const cableEndForces = {
    values: new Float64Array([0, 0, -100, 0, 0, 100]),
    offsets: new Uint32Array([0, 6]),
    elementIds: new Uint32Array([7]),
    bases: ['global'] as const,
    types: ['cable'],
  }
  const pureCableRun = {
    solverId: 'femrs',
    inputHash: 'h1',
    dofs: 3,
    derivedFingerprint: 'f1',
    elapsedMs: 1,
    ranAt: '2026-12-21T00:00:00Z',
    stages: [mkStage('索阶段', cableEndForces)],
  } as never
  const pureCableProj = projectStagedRun(pureCableRun)
  const pureCase = staticResultOf(pureCableProj.run.result.cases['索阶段'])!
  assert.equal(pureCase.localEndForces, undefined)
  assert.deepEqual(Array.from(pureCase.globalEndForces?.elementIds ?? []), [7])
  assert.deepEqual(Array.from(pureCase.globalEndForces?.values ?? []), [0, 0, -100, 0, 0, 100])

  // 2. 混合（local frame3d-plastic + global cable）→ 按各自 basis 分流
  const mixedEndForces = {
    values: new Float64Array([1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, -50, 0, 0, 50, 0, 0]),
    offsets: new Uint32Array([0, 12, 18]),
    elementIds: new Uint32Array([1, 2]),
    bases: ['local', 'global'] as const,
    types: ['frame3d-plastic', 'cable'],
  }
  const mixedRun = {
    solverId: 'femrs',
    inputHash: 'h2',
    dofs: 6,
    derivedFingerprint: 'f2',
    elapsedMs: 1,
    ranAt: '2026-12-21T00:00:00Z',
    stages: [mkStage('混合阶段', mixedEndForces)],
  } as never
  const mixedProj = projectStagedRun(mixedRun)
  const mixedCase = staticResultOf(mixedProj.run.result.cases['混合阶段'])!
  assert.deepEqual(Array.from(mixedCase.localEndForces?.elementIds ?? []), [1])
  assert.deepEqual(mixedCase.localEndForces?.bases, ['local'])
  assert.deepEqual(Array.from(mixedCase.localEndForces?.values ?? []), [1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12])
  assert.deepEqual(Array.from(mixedCase.globalEndForces?.elementIds ?? []), [2])
  assert.deepEqual(mixedCase.globalEndForces?.bases, ['global'])
  assert.deepEqual(Array.from(mixedCase.globalEndForces?.values ?? []), [-50, 0, 0, 50, 0, 0])
})
