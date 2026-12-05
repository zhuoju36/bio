import assert from 'node:assert/strict'
import { test } from 'node:test'

import { encodeIfcGuid } from '@building-in-one/bio-core'

import { CheckRegistry, runChecks, summarizeChecks } from './checks.ts'
import type { CheckContext, CheckResult, CheckSpec } from './checks.ts'
import { CONVENTIONS, FORMAT_VERSION_V8 } from './document.ts'
import type { ProjectDocumentV8 } from './document.ts'
import type { MetricResult } from './metrics.ts'
import type { AnalysisModel } from './model.ts'
import type { SolveResult } from './solver.ts'

/**
 * 验算契约的决策点：
 *
 *  - `runChecks` 只做"顺序 + 执行边界校验"，不替 spec 判断指标够不够；
 *  - 执行边界把"静默跳过""结论与条文对不上""NaN 冒充算过"当场变成可读的错误；
 *  - `CheckRegistry` 与 `MetricRegistry` 同构（重名抛错、可注销、list 按注册顺序）。
 *
 * 这里不验证任何真实条文（核心不含条文，见 ADR-0018 §三）；
 * 真实判据的样板见 `@building-in-one/bio-plugin-norm-cn`。
 */

/* ─────────────────────────── 夹具 ─────────────────────────── */

/** 只用于验证签名的最简文档；契约测试不依赖文档内容。 */
function blankDocument(): ProjectDocumentV8 {
  return {
    formatVersion: FORMAT_VERSION_V8,
    guid: encodeIfcGuid('00000000-0000-4000-8000-000000000001'),
    name: '验算契约测试',
    units: 'SI',
    conventions: CONVENTIONS,
    specializations: [],
    codes: [],
    nextId: 1,
    nextJointId: 1,
    joints: [],
    members: [],
    frameSections: [],
    surfaceSections: [],
    solidSections: [],
    cableSections: [],
    materials: [],
    groups: [],
    patterns: [],
    loadCases: [],
    loadCombinations: [],
    analysisConfig: {
      
      discretization: {},
      assumptions: { rigidDiaphragm: false, planeSection: true, slabInplaneStiffness: true },
    },
  }
}

function blankModel(): AnalysisModel {
  return { dofs: 6, nodes: [], elements: [] }
}

function solveResult(): SolveResult {
  return {
    cases: {},
    combinations: {},
    statuses: {},
    problems: {},
    provenance: {
      solverId: 'test-solver',
      solverVersion: '0.0.0',
      inputHash: 'deadbeef',
      elementTypes: [],
      timestamp: '2026-11-20T00:00:00+08:00',
    },
  }
}

/** 上下文；`metric` 缺省"什么都没登记"。 */
function context(overrides: Partial<CheckContext> = {}): CheckContext {
  return {
    document: blankDocument(),
    model: blankModel(),
    result: solveResult(),
    metric: () => [],
    ...overrides,
  }
}

/** 一条契约合规的结果；只在用例里覆盖要验的那个字段。 */
function resultOf(checkId: string, overrides: Partial<CheckResult> = {}): CheckResult {
  return {
    checkId,
    verdict: 'pass',
    criterion: '层间位移角 ≤ 1/550',
    inputs: {},
    codeVersion: 'v1',
    ...overrides,
  }
}

function specOf(
  id: string,
  evaluate: CheckSpec['evaluate'],
  overrides: Partial<CheckSpec> = {},
): CheckSpec {
  return {
    id,
    label: id,
    code: 'TEST-CODE',
    codeVersion: 'v1',
    requiresMetrics: [],
    evaluate,
    ...overrides,
  }
}

/* ─────────────────────────── 顺序与拼装 ─────────────────────────── */

test('runChecks 按 specs 顺序拼接，spec 内部顺序原样保留', () => {
  const first = specOf('a.1', () => [
    resultOf('a.1', { target: { kind: 'group', id: 7 } }),
    resultOf('a.1', { target: { kind: 'group', id: 3 } }),
  ])
  const second = specOf('b.2', () => [resultOf('b.2', { target: { kind: 'member', id: 9 } })])

  const results = runChecks([first, second], context())

  assert.deepEqual(
    results.map((result) => [result.checkId, result.target?.id]),
    [
      ['a.1', 7],
      ['a.1', 3],
      ['b.2', 9],
    ],
    '输出顺序只由 specs 顺序与 evaluate 顺序决定，不重排',
  )
})

test('空 specs 返回空数组（"没装规范插件"是调用方要展示的事实，不是异常）', () => {
  assert.deepEqual(runChecks([], context()), [])
})

test('一条 spec 可返回多条：同 checkId、不同实体与工况', () => {
  const spec = specOf('gb.test.1', () => [
    resultOf('gb.test.1', {
      target: { kind: 'group', id: 1 },
      caseName: '风载',
      demand: 1 / 600,
      capacity: 1 / 550,
      unit: 'rad',
    }),
    resultOf('gb.test.1', {
      target: { kind: 'group', id: 1 },
      caseName: '地震',
      verdict: 'fail',
      demand: 1 / 500,
      capacity: 1 / 550,
      unit: 'rad',
    }),
    resultOf('gb.test.1', {
      target: { kind: 'group', id: 2 },
      caseName: '地震',
      verdict: 'skipped',
      skipReason: '该层顶部没有结点',
    }),
  ])

  const results = runChecks([spec], context())

  assert.equal(results.length, 3)
  assert.deepEqual(
    results.map((result) => result.verdict),
    ['pass', 'fail', 'skipped'],
    '三态各自成立：pass / fail / skipped 互不冒充',
  )
  assert.ok(results.every((result) => result.checkId === 'gb.test.1'))
})

test('ctx 原样交给每个 spec：document / model / result 是同一个引用', () => {
  const ctx = context()
  const seen: CheckContext[] = []
  const specs = ['a', 'b'].map((id) =>
    specOf(id, (received) => {
      seen.push(received)
      return [resultOf(id)]
    }),
  )

  runChecks(specs, ctx)

  assert.equal(seen.length, 2)
  assert.equal(seen[0], ctx)
  assert.equal(seen[1], ctx)
})

test('ctx.memberElements 是可选契约：给了就原样交给 spec，缺省时不伪造空映射', () => {
  const mapping = new Map<number, readonly number[]>([[1, [7, 8]]])
  const seen: (ReadonlyMap<number, readonly number[]> | undefined)[] = []
  const specs = ['with-map', 'without-map'].map((id) =>
    specOf(id, (received) => {
      seen.push(received.memberElements)
      return [resultOf(id)]
    }),
  )

  // 同一个 spec 在不同上下文里跑：缺省必须是"没有这个键"，而不是空 Map——
  // 空 Map 会让"没给映射"与"构件没有单元"变成同一种状态，判据无法给出可操作原因。
  runChecks(specs, context({ memberElements: mapping }))
  runChecks(specs, context())

  assert.equal(seen[0], mapping, '给定时按引用原样交给 spec')
  assert.equal(seen[1], mapping)
  assert.equal(seen[2], undefined, '缺省时不得伪造空映射')
  assert.equal(seen[3], undefined)
})

test('spec 从 ctx.metric 取指标；未登记得到空数组而非异常', () => {
  const registered: MetricResult[] = [
    { kind: 'value', target: { kind: 'group', id: 1 }, caseName: '风载', value: 1 / 600 },
  ]
  const ctx = context({
    metric: (id) =>
      id === 'storey.drift-ratio'
        ? registered
        : [],
  })

  const spec = specOf(
    'probe',
    (received) => [
      resultOf('probe', {
        verdict: 'skipped',
        skipReason:
          received.metric('unknown.metric').length === 0
            ? '缺少指标提供者 unknown.metric，请装配对应特化插件'
            : '不应走到这里',
      }),
    ],
    { requiresMetrics: ['unknown.metric'] },
  )

  const [only] = runChecks([spec], ctx)
  assert.equal(only?.verdict, 'skipped')
  assert.match(only?.skipReason ?? '', /unknown\.metric/)
})

test('runChecks 不按 requiresMetrics 预判：缺失由 spec 自己写成 skipped', () => {
  // 这条用例锁定一个取舍：编排/契约层**不**在调用 spec 前短路。
  // 若核心自行按 requiresMetrics 造 skipped，spec 就没有机会说明"缺哪个插件"、
  // 也无法区分"指标没有提供者"与"指标有提供者但算不出来"。
  const spec = specOf(
    'needs.nothing',
    () => [resultOf('needs.nothing', { demand: 0.5, capacity: 1 })],
    { requiresMetrics: ['definitely.not.registered'] },
  )

  const [only] = runChecks([spec], context({ metric: () => [] }))

  assert.equal(only?.verdict, 'pass', 'requiresMetrics 是声明性数据，不是执行闸门')
  assert.equal(only?.skipReason, undefined)
})

/* ─────────────────── 执行边界：宁可当场拒绝，不许静默 ─────────────────── */

test('spec 返回空数组被拒绝：什么都不查必须显式表达为 skipped', () => {
  assert.throws(
    () => runChecks([specOf('empty', () => [])], context()),
    /没有产出任何判据[\s\S]*skipped \+ skipReason/,
  )
})

test('skipped 缺 skipReason 被拒绝（快照类结果也一样）', () => {
  assert.throws(
    () =>
      runChecks(
        [specOf('quiet', () => [resultOf('quiet', { verdict: 'skipped' })])],
        context(),
      ),
    /skipReason 为空/,
  )
})

test('空白 skipReason 也算没写', () => {
  assert.throws(
    () =>
      runChecks(
        [
          specOf('blank', () => [
            resultOf('blank', { verdict: 'skipped', skipReason: '   ' }),
          ]),
        ],
        context(),
      ),
    /skipReason 为空/,
  )
})

test('非 skipped 带 skipReason 被拒绝（结论与解释不能自相矛盾）', () => {
  assert.throws(
    () =>
      runChecks(
        [
          specOf('contradiction', () => [
            resultOf('contradiction', { verdict: 'pass', skipReason: '本来想跳过' }),
          ]),
        ],
        context(),
      ),
    /只有 skipped 可以有原因/,
  )
})

test('checkId 与 spec.id 不一致被拒绝（过滤与聚合都以 checkId 为键）', () => {
  assert.throws(
    () => runChecks([specOf('a.1', () => [resultOf('b.2')])], context()),
    /checkId="b\.2"，应等于 spec\.id="a\.1"/,
  )
})

test('codeVersion 与 spec.codeVersion 不一致被拒绝（结论必须只追溯一版条文）', () => {
  assert.throws(
    () =>
      runChecks(
        [specOf('a.1', () => [resultOf('a.1', { codeVersion: '2010 版' })])],
        context(),
      ),
    /codeVersion="2010 版".*spec\.codeVersion="v1"/,
  )
})

test('demand / capacity 出现 NaN 被拒绝（不能带着"看起来算过了"的数出结论）', () => {
  assert.throws(
    () =>
      runChecks(
        [specOf('nan', () => [resultOf('nan', { verdict: 'fail', demand: Number.NaN })])],
        context(),
      ),
    /demand=NaN 不是有限数值/,
  )

  assert.throws(
    () =>
      runChecks(
        [specOf('inf', () => [resultOf('inf', { capacity: Number.POSITIVE_INFINITY })])],
        context(),
      ),
    /capacity=Infinity 不是有限数值/,
  )
})

test('一次列出全部违规，避免改一个报一个', () => {
  assert.throws(
    () =>
      runChecks(
        [
          specOf('all.bad', () => [
            resultOf('other', { verdict: 'skipped', codeVersion: 'v0' }),
          ]),
        ],
        context(),
      ),
    (error: unknown) => {
      assert.ok(error instanceof Error)
      assert.match(error.message, /checkId="other"/)
      assert.match(error.message, /codeVersion="v0"/)
      assert.match(error.message, /skipReason 为空/)
      assert.match(error.message, /规范插件实现的错误/)
      return true
    },
  )
})

test('evaluate 抛错被包一层：消息带 spec id，并保留 cause', () => {
  const cause = new Error('指标实现崩了')
  assert.throws(
    () =>
      runChecks(
        [
          specOf('boom', () => {
            throw cause
          }),
        ],
        context(),
      ),
    (error: unknown) => {
      assert.ok(error instanceof Error)
      assert.match(error.message, /验算规格 "boom"/)
      assert.match(error.message, /指标实现崩了/)
      assert.match(error.message, /返回 skipped \+ skipReason 并继续/)
      assert.equal(error.cause, cause)
      return true
    },
  )
})

/* ─────────────────────────── 注册表 ─────────────────────────── */

test('CheckRegistry：登记后可按 id 查、出现在 list，注销后消失', () => {
  const registry = new CheckRegistry()
  const handle = registry.register(specOf('gb.1', () => []))

  assert.equal(registry.has('gb.1'), true)
  assert.equal(registry.get('gb.1')?.id, 'gb.1')
  assert.deepEqual(registry.list().map((spec) => spec.id), ['gb.1'])

  handle.dispose()
  assert.equal(registry.has('gb.1'), false)
  assert.equal(registry.get('gb.1'), undefined)
  assert.deepEqual(registry.list(), [])

  // 注销后可以重新登记同一 id（热重载会走这条路）。
  registry.register(specOf('gb.1', () => []))
  assert.equal(registry.has('gb.1'), true)
})

test('CheckRegistry：重复 id 登记失败，且原规格不被替换', () => {
  const registry = new CheckRegistry()
  const original = specOf('gb.1', () => [])
  registry.register(original)

  assert.throws(() => registry.register(specOf('gb.1', () => [])), /验算规格已登记: gb\.1/)
  assert.equal(registry.list().length, 1)
  assert.equal(registry.get('gb.1'), original, '重名不能悄悄换实现')
})

test('CheckRegistry.list 按注册顺序（也是默认验算与展示顺序）', () => {
  const registry = new CheckRegistry()
  registry.register(specOf('c.3', () => []))
  registry.register(specOf('a.1', () => []))
  registry.register(specOf('b.2', () => []))

  assert.deepEqual(
    registry.list().map((spec) => spec.id),
    ['c.3', 'a.1', 'b.2'],
    '不做字典序重排：条文顺序由插件作者按计算书章节决定',
  )
})

/* ─────────────────────────── 汇总 ─────────────────────────── */

/**
 * 汇总的决策点：**"没有结论"必须有自己的取值**。
 *
 * 界面很容易写成 `results.every((r) => r.verdict === 'pass')`，而它
 * 对空数组返回 `true`——"一项没跑"会被渲染成"全部通过"。
 * 这一节把 `none` / `pass` / `fail` 的边界钉死。
 */

function resultsOf(verdicts: readonly CheckResult['verdict'][]): readonly CheckResult[] {
  return verdicts.map((verdict, index) =>
    resultOf('summary', verdict === 'skipped'
      ? { verdict, skipReason: `第 ${index + 1} 条算不出来` }
      : { verdict }),
  )
}

test('汇总：空数组是 none（不是 pass）——「一项没跑」不能渲染成「全部通过」', () => {
  assert.deepEqual(summarizeChecks([]), {
    total: 0,
    pass: 0,
    fail: 0,
    skipped: 0,
    verdict: 'none',
  })

  // 这条断言说明为什么必须有 summarizeChecks：最自然的那行代码会给出 true。
  assert.equal([].every(() => true), true, '空数组的 every 恒为 true——所以不能拿它当汇总结论')
})

test('汇总：全部 skipped 是 none（无法判断 ≠ 满足规范）', () => {
  const summary = summarizeChecks(resultsOf(['skipped', 'skipped', 'skipped']))

  assert.deepEqual(summary, { total: 3, pass: 0, fail: 0, skipped: 3, verdict: 'none' })
})

test('汇总：任一 fail 即 fail，即使其余全部通过', () => {
  const summary = summarizeChecks(resultsOf(['pass', 'fail', 'pass', 'skipped']))

  assert.deepEqual(summary, { total: 4, pass: 2, fail: 1, skipped: 1, verdict: 'fail' })
})

test('汇总：全部通过 → pass，计数完整', () => {
  assert.deepEqual(summarizeChecks(resultsOf(['pass', 'pass'])), {
    total: 2,
    pass: 2,
    fail: 0,
    skipped: 0,
    verdict: 'pass',
  })
})

test('汇总：有 pass 时跳过项不否决通过，但 skipped 计数必须保留', () => {
  // "跳过"是"这条没验成"，不是"整体不通过"；但界面要靠计数把
  // 「9 通过 / 2 跳过」显示出来，否则用户以为 11 项都验了。
  assert.deepEqual(summarizeChecks(resultsOf(['pass', 'skipped', 'pass'])), {
    total: 3,
    pass: 2,
    fail: 0,
    skipped: 1,
    verdict: 'pass',
  })
})

test('汇总：total 恒等于三类计数之和（不会漏算或重复）', () => {
  for (const verdicts of [
    [],
    ['pass'],
    ['fail'],
    ['skipped'],
    ['pass', 'fail', 'skipped', 'pass', 'skipped'],
  ] as const) {
    const summary = summarizeChecks(resultsOf(verdicts))
    assert.equal(summary.total, summary.pass + summary.fail + summary.skipped)
    assert.equal(summary.total, verdicts.length)
  }
})
