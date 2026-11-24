import assert from 'node:assert/strict'
import { test } from 'node:test'

import {
  buildCaseGraph,
  continuationChainClassOf,
  continuationChainsFrom,
  invalidateDependents,
  planRun,
  topologicalOrder,
} from './case-graph.ts'
import type { CaseGraph, CaseStatusTable } from './case-graph.ts'
import type { DocumentLoadCase, DocumentLoadCombination, ProjectDocument } from './document.ts'

/**
 * 依赖图 / 状态机（ADR-0024 §2）的单测。
 *
 * 这里只构造**文档里与依赖有关的字段**：`buildCaseGraph` 是纯函数，不读其它字段。
 * 用 `as unknown as ProjectDocument` 是刻意的：外部文档（磁盘 / 手改 JSON）在运行时
 * 不受类型约束，纯函数必须对缺字段也给出 issue 而不是崩掉。
 */

function linearCase(
  name: string,
  extra: Partial<Pick<DocumentLoadCase, 'continuesFrom' | 'loads'>> = {},
): DocumentLoadCase {
  return {
    name,
    type: 'linear-static',
    ...(extra.loads === undefined ? {} : { loads: extra.loads }),
    ...(extra.continuesFrom === undefined ? {} : { continuesFrom: extra.continuesFrom }),
    spec: { type: 'linear-static' },
  }
}

function nonlinearCase(name: string, continuesFrom?: string): DocumentLoadCase {
  return {
    name,
    type: 'nonlinear-static',
    ...(continuesFrom === undefined ? {} : { continuesFrom }),
    spec: {
      type: 'nonlinear-static',
      numSteps: 10,
      tolerance: 1e-6,
      maxIterations: 20,
      loadApplication: 'full',
    },
  }
}

function modalCase(name: string, numModes = 10): DocumentLoadCase {
  return { name, type: 'modal', spec: { type: 'modal', numModes, massSource: 'dead', method: 'eigen' } }
}

function spectrumCase(name: string, modalCaseName: string): DocumentLoadCase {
  return {
    name,
    type: 'response-spectrum',
    spec: {
      type: 'response-spectrum',
      modalCase: modalCaseName,
      combination: 'cqc',
      damping: 0.05,
      spectrum: {
        kind: 'inline',
        valueKind: 'acceleration',
        points: [
          { period: 0, value: 1 },
          { period: 1, value: 0.5 },
        ],
      },
    },
  }
}

function bucklingCase(name: string, referenceCase: string): DocumentLoadCase {
  return {
    name,
    type: 'buckling',
    spec: { type: 'buckling', numModes: 3, referenceCase },
  }
}

function documentWith(
  loadCases: readonly DocumentLoadCase[],
  loadCombinations: readonly DocumentLoadCombination[] = [],
): ProjectDocument {
  // 断言说明：依赖图只读 name/type/spec/continuesFrom 与组合的 name/factors，
  // 其余文档字段没有意义；这里构造的是"最小可读"的运行时对象。
  return {
    loadCases,
    loadCombinations,
  } as unknown as ProjectDocument
}

function edgesOf(graph: CaseGraph, name: string): readonly string[] {
  return graph.nodes
    .filter((node) => node.name === name && node.kind === 'case')
    .flatMap((node) => node.dependsOn)
}

/* ───────────────────────────── 图推导 ───────────────────────────── */

test('依赖图：线性续算链 A←B←C 的边方向是"后继依赖前者"', () => {
  const graph = buildCaseGraph(
    documentWith([nonlinearCase('A'), nonlinearCase('B', 'A'), nonlinearCase('C', 'B')]),
  )

  assert.deepEqual(graph.issues, [])
  assert.deepEqual(edgesOf(graph, 'B'), ['A'])
  assert.deepEqual(edgesOf(graph, 'C'), ['B'])
  assert.deepEqual(edgesOf(graph, 'A'), [])
  assert.deepEqual(
    graph.nodes.map((node) => node.reason),
    ['continuesFrom', 'continuesFrom'],
  )
  const order = topologicalOrder(graph)
  assert.deepEqual(order, { order: ['A', 'B', 'C'], cycles: [] })
})

test('依赖图：一个工况被两个下游继承（二叉树），两条边都指向同一个前置', () => {
  const graph = buildCaseGraph(
    documentWith([nonlinearCase('A'), nonlinearCase('B', 'A'), nonlinearCase('C', 'A')]),
  )
  assert.deepEqual(edgesOf(graph, 'B'), ['A'])
  assert.deepEqual(edgesOf(graph, 'C'), ['A'])
  // 拓扑序里 A 必须排在 B、C 之前；B 与 C 之间没有顺序约束（同一层）。
  const { order } = topologicalOrder(graph)
  assert.equal(order[0], 'A')
  assert.deepEqual([...order].sort(), ['A', 'B', 'C'])
})

test('依赖图：模态 / 反应谱 / 屈曲 / 超静定的边来源各有 reason', () => {
  const graph = buildCaseGraph(
    documentWith([
      linearCase('恒载'),
      modalCase('模态'),
      spectrumCase('反应谱', '模态'),
      bucklingCase('屈曲', '恒载'),
    ]),
  )

  assert.deepEqual(graph.issues, [])
  assert.deepEqual(
    graph.nodes.map((node) => [node.name, node.dependsOn, node.reason]).sort(),
    [
      ['反应谱', ['模态'], 'modalCase'],
      ['屈曲', ['恒载'], 'referenceCase'],
    ].sort(),
  )
})

test('依赖图：组合是节点，边指向它的每个工况（reason = combination）', () => {
  const graph = buildCaseGraph(
    documentWith(
      [linearCase('恒载'), linearCase('风载')],
      [{ name: '基本组合', kind: 'linear-add', factors: { 恒载: 1.2, 风载: 1.4 } }],
    ),
  )
  const combinationNode = graph.nodes.find((node) => node.kind === 'combination')
  assert.ok(combinationNode !== undefined)
  assert.equal(combinationNode.name, '基本组合')
  assert.equal(combinationNode.reason, 'combination')
  assert.deepEqual([...combinationNode.dependsOn].sort(), ['恒载', '风载'])
  assert.deepEqual(graph.issues, [])
})

test('依赖图：悬空引用报 issue 并点名引用方，仍建边（不抛异常）', () => {
  const graph = buildCaseGraph(
    documentWith(
      [nonlinearCase('A', '不存在的工况'), modalCase('模态'), spectrumCase('反应谱', '不存在')],
      [{ name: '组合', kind: 'linear-add', factors: { 也: 1 } }],
    ),
  )
  const dangling = graph.issues.filter((issue) => issue.code === 'case-graph-dangling-reference')
  assert.equal(dangling.length, 3, '三个不同的悬空目标应各报一条')
  const mentioned = dangling.map((issue) => issue.subject).sort()
  assert.deepEqual(mentioned, ['不存在', '不存在的工况', '也'])
  // 悬空目标仍在 dependsOn 里：拓扑排序要能"看见"它，而不是当成没有依赖。
  assert.deepEqual(edgesOf(graph, 'A'), ['不存在的工况'])
})

test('依赖图：重名工况报 issue，且只保留第一条（不让引用指向不确定的一条）', () => {
  const graph = buildCaseGraph(documentWith([linearCase('A'), linearCase('A'), linearCase('A')]))
  const duplicate = graph.issues.find((issue) => issue.code === 'case-graph-case-name-duplicate')
  assert.ok(duplicate !== undefined)
  assert.equal(duplicate.subject, 'A')
})

test('依赖图：组合与工况重名报 case-graph-name-ambiguous（同一名字不能有两种东西）', () => {
  const graph = buildCaseGraph(
    documentWith([linearCase('X')], [{ name: 'X', kind: 'linear-add', factors: { X: 1 } }]),
  )
  assert.ok(graph.issues.some((issue) => issue.code === 'case-graph-name-ambiguous'))
})

test('依赖图：畸形文档（loadCases 不是数组）只报 issue、不抛异常', () => {
  const graph = buildCaseGraph({ loadCases: 'bad' } as unknown as ProjectDocument)
  assert.ok(graph.issues.some((issue) => issue.code === 'case-graph-loadcases-malformed'))
  assert.deepEqual(graph.nodes, [])
})

/* ───────────────────────────── 拓扑排序 ───────────────────────────── */

test('拓扑排序：自指是最短环——order 为空、cycles 列出工况名', () => {
  const graph = buildCaseGraph(documentWith([nonlinearCase('A', 'A')]))
  const result = topologicalOrder(graph)
  assert.deepEqual(result.order, [], '有环时不能给"看起来能跑"的顺序')
  assert.deepEqual(result.cycles, [['A']])
})

test('拓扑排序：三元环 A→B→C→A 返回环上的工况名，不猜顺序', () => {
  const graph = buildCaseGraph(
    documentWith([nonlinearCase('A', 'C'), nonlinearCase('B', 'A'), nonlinearCase('C', 'B')]),
  )
  const result = topologicalOrder(graph)
  assert.deepEqual(result.order, [])
  assert.equal(result.cycles.length, 1)
  assert.deepEqual([...(result.cycles[0] ?? [])].sort(), ['A', 'B', 'C'])
})

test('拓扑排序：两个互不相交的环各报一条', () => {
  const graph = buildCaseGraph(
    documentWith([
      nonlinearCase('A', 'B'),
      nonlinearCase('B', 'A'),
      nonlinearCase('C', 'D'),
      nonlinearCase('D', 'C'),
    ]),
  )
  const { cycles } = topologicalOrder(graph)
  assert.equal(cycles.length, 2)
  assert.deepEqual(
    cycles.map((cycle) => [...cycle].sort()),
    [
      ['A', 'B'],
      ['C', 'D'],
    ],
  )
})

test('拓扑排序：被环挡住的下游工况不算"环上"，但也不出现在 order 里', () => {
  const graph = buildCaseGraph(
    documentWith([nonlinearCase('A', 'B'), nonlinearCase('B', 'A'), nonlinearCase('C', 'A')]),
  )
  const result = topologicalOrder(graph)
  assert.deepEqual(result.order, [])
  const cycleNames = result.cycles.flat()
  assert.deepEqual([...cycleNames].sort(), ['A', 'B'])
  assert.equal(cycleNames.includes('C'), false)
})

test('拓扑排序：无环时前置一定在前（即使文档里顺序是反的）', () => {
  const graph = buildCaseGraph(
    documentWith([nonlinearCase('C', 'B'), nonlinearCase('B', 'A'), nonlinearCase('A')]),
  )
  assert.deepEqual(topologicalOrder(graph).order, ['A', 'B', 'C'])
})

/* ───────────────────────────── 执行计划 ───────────────────────────── */

const allNotRun = (names: readonly string[]): CaseStatusTable =>
  Object.fromEntries(names.map((name) => [name, 'not-run' as const]))

test('planRun：点 Run 一条工况时自动纳入它的全部前置（拓扑序）', () => {
  const graph = buildCaseGraph(
    documentWith([nonlinearCase('A'), nonlinearCase('B', 'A'), nonlinearCase('C', 'B')]),
  )
  const plan = planRun(graph, allNotRun(['A', 'B', 'C']), ['C'])
  assert.deepEqual(plan.runOrder, ['A', 'B', 'C'])
  assert.deepEqual(plan.blocked, [])
})

test('planRun：请求多条时按依赖合并去重（同一前置只出现一次）', () => {
  const graph = buildCaseGraph(
    documentWith([nonlinearCase('A'), nonlinearCase('B', 'A'), nonlinearCase('C', 'A')]),
  )
  const plan = planRun(graph, allNotRun(['A', 'B', 'C']), ['B', 'C'])
  assert.deepEqual(plan.runOrder, ['A', 'B', 'C'])
})

test('planRun：前置不在文档里 → blocked 指出缺的名字（不从零偷算）', () => {
  const graph = buildCaseGraph(documentWith([nonlinearCase('A', '缺失')]))
  const plan = planRun(graph, allNotRun(['A']), ['A'])
  // 不存在的工况不进 runOrder（不能"跑"一条文档里没有的工况），
  // 但 blocked 必须点名它，让用户去补。
  assert.deepEqual(plan.runOrder, ['A'])
  assert.deepEqual(plan.blocked, [{ name: 'A', missing: '缺失' }])
})

test('planRun：有环时环上工况进 blocked，不静默给一个顺序', () => {
  const graph = buildCaseGraph(
    documentWith([nonlinearCase('A', 'B'), nonlinearCase('B', 'A')]),
  )
  const plan = planRun(graph, allNotRun(['A', 'B']), ['A'])
  assert.equal(plan.blocked.length, 2)
  assert.deepEqual(plan.blocked.map((entry) => entry.name).sort(), ['A', 'B'])
})

test('planRun：组合不是执行单元——即使被请求也不进 runOrder', () => {
  const graph = buildCaseGraph(
    documentWith(
      [linearCase('恒载'), linearCase('风载')],
      [{ name: '组合', kind: 'linear-add', factors: { 恒载: 1, 风载: 1 } }],
    ),
  )
  const plan = planRun(graph, allNotRun(['恒载', '风载']), ['组合'])
  assert.deepEqual(plan.runOrder, [])
})

/* ───────────────────────────── 级联失效 ───────────────────────────── */

test('invalidateDependents：改一条工况 → 它自己与全部下游置 not-run，其余保留', () => {
  const graph = buildCaseGraph(
    documentWith([nonlinearCase('A'), nonlinearCase('B', 'A'), nonlinearCase('C', 'B'), nonlinearCase('D')]),
  )
  const statuses: CaseStatusTable = {
    A: 'finished',
    B: 'finished',
    C: 'finished',
    D: 'finished',
  }
  const next = invalidateDependents(graph, statuses, ['A'])
  assert.deepEqual(next, {
    A: 'not-run',
    B: 'not-run',
    C: 'not-run',
    D: 'finished',
  })
})

test('invalidateDependents：二叉树的两个下游都失效', () => {
  const graph = buildCaseGraph(
    documentWith([nonlinearCase('A'), nonlinearCase('B', 'A'), nonlinearCase('C', 'A')]),
  )
  const next = invalidateDependents(graph, { A: 'finished', B: 'finished', C: 'finished' }, ['A'])
  assert.deepEqual(next, { A: 'not-run', B: 'not-run', C: 'not-run' })
})

test('invalidateDependents：经过模态依赖的反应谱也被级联失效', () => {
  const graph = buildCaseGraph(
    documentWith([modalCase('模态'), spectrumCase('反应谱', '模态')]),
  )
  const next = invalidateDependents(graph, { 模态: 'finished', 反应谱: 'finished' }, ['模态'])
  assert.deepEqual(next, { 模态: 'not-run', 反应谱: 'not-run' })
})

test('invalidateDependents：不修改入参（纯函数）', () => {
  const graph = buildCaseGraph(documentWith([nonlinearCase('A'), nonlinearCase('B', 'A')]))
  const statuses: CaseStatusTable = { A: 'finished', B: 'finished' }
  invalidateDependents(graph, statuses, ['A'])
  assert.deepEqual(statuses, { A: 'finished', B: 'finished' })
})

/* ─────────────────── 续算链（P4：执行单位是整条链） ─────────────────── */

test('续算链：一条线性链按拓扑序返回（链头在前，不受文档顺序影响）', () => {
  const chains = continuationChainsFrom([linearCase('C', { continuesFrom: 'B' }), linearCase('B', { continuesFrom: 'A' }), linearCase('A')])
  assert.deepEqual(chains, [['A', 'B', 'C']])
})

test('续算链：没有 continuesFrom 的工况各算一条"长度 1"的链（单工况仍是执行单元）', () => {
  assert.deepEqual(continuationChainsFrom([linearCase('A'), linearCase('B')]), [['A'], ['B']])
})

test('续算链：分叉（A→B、A→C）是两条链，不是一条 [A,B,C]', () => {
  // 内核只有"上一阶段末"一份状态：把 B、C 串起来会让 C 继承 B 的末态。
  const chains = continuationChainsFrom([
    linearCase('A'),
    linearCase('B', { continuesFrom: 'A' }),
    linearCase('C', { continuesFrom: 'A' }),
  ])
  assert.deepEqual(chains, [
    ['A', 'B'],
    ['A', 'C'],
  ])
})

test('续算链：悬空 / 自指 / 环上的工况不进任何链（由悬空引用与环的报错负责）', () => {
  const chains = continuationChainsFrom([
    linearCase('A', { continuesFrom: '不存在' }),
    linearCase('S', { continuesFrom: 'S' }),
    linearCase('X', { continuesFrom: 'Y' }),
    linearCase('Y', { continuesFrom: 'X' }),
    linearCase('正常'),
  ])
  // 悬空 / 自指 / 环成员都成了"没有合法前置"的结点 → 各自一条单元素链；
  // 它们**不会**被执行（planRun 报 case-missing / cycle），这里只钉住"不拼出假链"。
  for (const chain of chains) {
    assert.ok(chain.length === 1, `不该把断链/环拼成多步链：${JSON.stringify(chain)}`)
  }
  assert.ok(chains.every((chain) => (chain[0] ?? '').length > 0))
})

test('续算链：畸形输入（非数组 / 非对象条目）返回空而不抛', () => {
  assert.deepEqual(continuationChainsFrom(undefined), [])
  assert.deepEqual(continuationChainsFrom('nope'), [])
  assert.deepEqual(continuationChainsFrom([null, 42, { name: '' }, { name: 'A' }]), [['A']])
})

test('续算链类别：只有 linear-static / nonlinear-static(standard) 能作为链端点', () => {
  assert.equal(continuationChainClassOf(linearCase('A')), 'linear-static')
  assert.equal(continuationChainClassOf(nonlinearCase('A')), 'nonlinear-static')
  // p-Δ / 弧长 / 位移控制：末态是"一次加载到参考荷载"的终态，不是增量状态。
  for (const solution of ['p-delta', 'arc-length', 'displacement-control'] as const) {
    assert.equal(
      continuationChainClassOf({
        name: 'A',
        type: 'nonlinear-static',
        spec: {
          type: 'nonlinear-static',
          numSteps: 10,
          tolerance: 1e-6,
          maxIterations: 20,
          loadApplication: 'full',
          solution,
        },
      }),
      undefined,
      `solution=${solution} 不能作为续算端点`,
    )
  }
  // 时程需要瞬态状态传递（未实现）/ 模态没有该语义。
  assert.equal(
    continuationChainClassOf({
      name: 'TH',
      type: 'time-history',
      spec: { type: 'time-history', linearity: 'nonlinear', method: 'direct', dt: 0.01, steps: 10, loads: [] },
    }),
    undefined,
  )
  assert.equal(continuationChainClassOf({ name: 'M', type: 'modal', spec: { type: 'modal' } }), undefined)
  // 畸形输入：返回 undefined 而不是抛。
  assert.equal(continuationChainClassOf(undefined), undefined)
  assert.equal(continuationChainClassOf({ name: 'X', type: 'linear-static' }), 'linear-static')
  assert.equal(continuationChainClassOf({ name: 'X', type: 'unknown-type' }), undefined)
})
