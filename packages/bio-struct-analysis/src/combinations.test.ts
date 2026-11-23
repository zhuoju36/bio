import assert from 'node:assert/strict'
import { test } from 'node:test'

import { CONVENTIONS, FORMAT_VERSION } from './document.ts'
import type { DocumentLoadCase, ProjectDocument } from './document.ts'
import {
  CombinationGeneratorRegistryImpl,
  findSinglePatternCase,
  validateCombinationGeneration,
} from './combinations.ts'
import type { CombinationGeneration, CombinationGeneratorSpec } from './combinations.ts'

/**
 * 自动组合生成契约的**机制层**测试：
 *
 *  - 注册表（重名、注销、顺序）；
 *  - `validateCombinationGeneration` 对**畸形输入**的行为（报问题并继续，不抛 TypeError）；
 *  - `findSinglePatternCase` 的口径（只认"单样式、系数 1"）。
 *
 * 具体规范系数的测试在 `bio-plugin-norm-cn/src/combinations.test.ts`。
 */

/* ─────────────────────────── 夹具 ─────────────────────────── */

function loadCase(id: number, name: string, patternId: number, factor?: number): DocumentLoadCase {
  return {
    id,
    name,
    patterns: [{ patternId, ...(factor === undefined ? {} : { factor }) }],
  }
}

function documentWithCases(): Pick<ProjectDocument, 'loadCases'> {
  return {
    loadCases: [loadCase(10, '恒载', 10), loadCase(11, '活载', 11), loadCase(12, '风载', 12)],
  }
}

function spec(id: string, label = id): CombinationGeneratorSpec {
  return {
    id,
    label,
    code: 'GB 50068-2018',
    codeVersion: '2018',
    generate: () => ({ combinations: [], notes: [], problems: [] }),
  }
}

function generation(overrides: Partial<CombinationGeneration> = {}): CombinationGeneration {
  return { combinations: [], notes: [], problems: [], ...overrides }
}

/* ─────────────────────────── 注册表 ─────────────────────────── */

test('注册表：register 后可 list/get/has，dispose 后消失', () => {
  const registry = new CombinationGeneratorRegistryImpl()
  assert.deepEqual(registry.list(), [])
  assert.equal(registry.has('gb50068-auto'), false)
  assert.equal(registry.get('gb50068-auto'), undefined)

  const disposable = registry.register(spec('gb50068-auto', 'GB 50068 自动组合'))

  assert.equal(registry.has('gb50068-auto'), true)
  assert.equal(registry.get('gb50068-auto')?.label, 'GB 50068 自动组合')
  assert.deepEqual(
    registry.list().map((item) => item.id),
    ['gb50068-auto'],
  )

  disposable()
  assert.equal(registry.has('gb50068-auto'), false)
  assert.deepEqual(registry.list(), [], '注销后必须从活表里消失')
})

test('注册表：同一 id 重复登记显式失败（不静默替换）', () => {
  const registry = new CombinationGeneratorRegistryImpl()
  registry.register(spec('gb50068-auto'))

  assert.throws(
    () => registry.register(spec('gb50068-auto')),
    /组合生成器已登记: gb50068-auto/,
    '两个实现共用一个 id 会让"用的哪套系数"不可判定',
  )
})

test('注册表：注销后可以换一个实现重新登记', () => {
  const registry = new CombinationGeneratorRegistryImpl()
  const first = registry.register(spec('gb50068-auto', '旧版'))
  first()

  registry.register(spec('gb50068-auto', '新版'))
  assert.equal(registry.get('gb50068-auto')?.label, '新版')
})

test('注册表：list 按登记顺序，且返回的是副本', () => {
  const registry = new CombinationGeneratorRegistryImpl()
  registry.register(spec('b'))
  registry.register(spec('a'))
  registry.register(spec('c'))

  const listed = registry.list()
  assert.deepEqual(
    listed.map((item) => item.id),
    ['b', 'a', 'c'],
    '顺序 = 登记顺序（界面与报告按同一顺序展示）',
  )

  // 返回副本：调用方持有的数组与注册表内部不是同一个对象。
  assert.notEqual(listed, registry.list(), 'list() 每次返回新的数组')
  ;(listed as CombinationGeneratorSpec[]).pop()
  assert.equal(registry.list().length, 3, '副本被改不回调注册表')
})

test('注册表：dispose 幂等，重复调用不会误删后来登记的同 id 实现', () => {
  const registry = new CombinationGeneratorRegistryImpl()
  const first = registry.register(spec('gb50068-auto', '第一版'))
  first()

  const second = registry.register(spec('gb50068-auto', '第二版'))
  first() // 旧句柄再调一次：不能把新实现删掉

  assert.equal(registry.get('gb50068-auto')?.label, '第二版')
  second()
  assert.equal(registry.has('gb50068-auto'), false)
})

/* ─────────────────── validateCombinationGeneration ─────────────────── */

test('校验：合法生成结果没有问题', () => {
  const problems = validateCombinationGeneration(
    generation({
      combinations: [
        {
          name: '基本组合',
          kind: 'fundamental',
          factors: [
            { caseId: 10, factor: 1.3 },
            { caseId: 11, factor: 1.5 },
          ],
        },
      ],
    }),
    documentWithCases(),
  )
  assert.deepEqual(problems, [])
})

test('校验：畸形输入报问题并继续，不抛 TypeError', () => {
  for (const bad of [null, undefined, 42, 'x', [], true]) {
    let problems: readonly string[] = []
    assert.doesNotThrow(() => {
      problems = validateCombinationGeneration(bad, documentWithCases())
    }, `输入 ${String(bad)} 不该抛异常`)
    assert.equal(problems.length, 1, `${String(bad)} 应报一条"不是对象"的问题`)
    assert.match(problems[0] ?? '', /不是 CombinationGeneration 对象/)
  }
})

test('校验：document 本身畸形（null / 缺 loadCases）也不抛，按"没有工况"报悬空', () => {
  const generationWithCase = generation({
    combinations: [
      { name: '组合', kind: 'fundamental', factors: [{ caseId: 10, factor: 1 }] },
    ],
  })

  assert.doesNotThrow(() => {
    // 校验器是只读诊断入口：外部文档可能来自磁盘/网络，畸形时也要给出问题清单。
    const noDocument = null as unknown as Pick<ProjectDocument, 'loadCases'>
    assert.ok(
      validateCombinationGeneration(generationWithCase, noDocument).some((problem) =>
        /caseId=10 不是文档里的荷载工况/.test(problem),
      ),
    )
  })

  assert.doesNotThrow(() => {
    const noCases = {} as unknown as Pick<ProjectDocument, 'loadCases'>
    assert.ok(
      validateCombinationGeneration(generationWithCase, noCases).some((problem) =>
        /caseId=10 不是文档里的荷载工况/.test(problem),
      ),
    )
  })
})

test('校验：顶层三个字段不是数组 → 报问题且不崩', () => {
  const problems = validateCombinationGeneration(
    { combinations: null, notes: 'x', problems: {} },
    documentWithCases(),
  )
  assert.ok(problems.some((problem) => /combinations 必须是数组/.test(problem)))
  assert.ok(problems.some((problem) => /notes 必须是字符串数组/.test(problem)))
  assert.ok(problems.some((problem) => /problems 必须是字符串数组/.test(problem)))
})

test('校验：notes/problems 里的非字符串项逐个点名', () => {
  const problems = validateCombinationGeneration(
    { combinations: [], notes: ['ok', 42, ''], problems: [null] },
    documentWithCases(),
  )
  assert.ok(problems.some((problem) => /notes\[1\]/.test(problem)))
  assert.ok(problems.some((problem) => /notes\[2\]/.test(problem)))
  assert.ok(problems.some((problem) => /problems\[0\]/.test(problem)))
})

test('校验：一条组合里的所有字段问题一次列全', () => {
  const problems = validateCombinationGeneration(
    generation({
      combinations: [
        {
          name: '',
          kind: 'whatever',
          factors: [
            { caseId: 999, factor: 1 },
            { caseId: 10, factor: Number.NaN },
            { caseId: 11, factor: 0 },
            { caseId: 11, factor: 1.5 },
          ],
        },
      ],
    }),
    documentWithCases(),
  )

  assert.ok(problems.some((problem) => /name 必须是非空字符串/.test(problem)))
  assert.ok(problems.some((problem) => /kind 必须是/.test(problem)))
  assert.ok(problems.some((problem) => /caseId=999 不是文档里的荷载工况/.test(problem)))
  assert.ok(problems.some((problem) => /factor 必须是有限数值/.test(problem)))
  assert.ok(problems.some((problem) => /factor=0 等于不参与组合/.test(problem)))
  assert.ok(problems.some((problem) => /caseId=11 在同一组合里重复出现/.test(problem)))
})

test('校验：空 factors 与缺 factors 都报问题；不因为缺分项就丢掉其余检查', () => {
  const problems = validateCombinationGeneration(
    generation({
      combinations: [
        { name: '空分项', kind: 'fundamental', factors: [] },
        { name: '缺分项', kind: 'characteristic' },
      ],
    }),
    documentWithCases(),
  )
  assert.equal(
    problems.filter((problem) => /factors 必须是至少一个分项/.test(problem)).length,
    2,
  )
})

test('校验：组合项不是对象、caseId 不是正整数时逐个报问题', () => {
  const problems = validateCombinationGeneration(
    generation({
      combinations: ['不是对象', { name: 'x', kind: 'fundamental', factors: ['x', { caseId: 0 }] }],
    }),
    documentWithCases(),
  )
  assert.ok(problems.some((problem) => /combinations\[0\] 必须是对象/.test(problem)))
  assert.ok(problems.some((problem) => /combinations\[1\]\.factors\[0\] 必须是/.test(problem)))
  assert.ok(problems.some((problem) => /caseId 必须是正整数/.test(problem)))
})

test('校验：只读 document 的工况，不读 store / 不需要完整文档', () => {
  // 这个签名刻意只要求 loadCases：生成器与校验器都不该反向依赖 store。
  const problems = validateCombinationGeneration(
    generation({
      combinations: [
        { name: '组合', kind: 'fundamental', factors: [{ caseId: 10, factor: 1 }] },
      ],
    }),
    { loadCases: [loadCase(10, '恒载', 10)] },
  )
  assert.deepEqual(problems, [])
})

/* ─────────────────────── findSinglePatternCase ─────────────────────── */

test('单样式工况：factor 缺省视为 1，显式 1 也接受', () => {
  const cases = [loadCase(1, '缺省', 10), loadCase(2, '显式', 11, 1)]
  assert.equal(findSinglePatternCase(cases, 10), 1)
  assert.equal(findSinglePatternCase(cases, 11), 2)
})

test('单样式工况：折减系数（≠1）不算"一一对应"', () => {
  // 0.9 说明这是折减工况；拿它当"样式基准工况"会把折减算两次。
  const cases = [loadCase(1, '折减', 10, 0.9)]
  assert.equal(findSinglePatternCase(cases, 10), undefined)
})

test('单样式工况：引用多个样式的工况不算"一一对应"', () => {
  const cases: DocumentLoadCase[] = [
    { name: '混合', type: 'linear-static', loads: [{ patternId: 10 }, { patternId: 11 }], spec: { type: 'linear-static' } },
  ]
  assert.equal(findSinglePatternCase(cases, 10), undefined)
})

test('单样式工况：找不到、空列表、畸形输入都返回 undefined 而不抛', () => {
  assert.equal(findSinglePatternCase([], 10), undefined)
  assert.equal(findSinglePatternCase([loadCase(1, '别的', 99)], 10), undefined)
  assert.doesNotThrow(() => {
    // 运行时输入可能来自手改 JSON：patterns 缺失/不是数组不能让查找崩掉。
    // 刻意用 `as unknown as` 直接构造畸形文档——校验/查找类函数必须报问题并继续。
    const malformed = [{ id: 1, name: '坏', patterns: null }] as unknown as DocumentLoadCase[]
    assert.equal(findSinglePatternCase(malformed, 10), undefined)
  })
})

/* ─────────────────────────── 契约不变式 ─────────────────────────── */

test('契约：生成器只吃 ProjectDocument（不读 store）——用纯文档对象直接调用', () => {
  // 这条用例锁定"依赖方向"：spec.generate 的入参是一个普通对象，
  // 没有 store、没有 cordis ctx、没有全局注册表。
  const calls: ProjectDocument[] = []
  const generator = spec('pure')
  const pure: CombinationGeneratorSpec = {
    ...generator,
    generate: (doc) => {
      calls.push(doc)
      return generation()
    },
  }
  const document = {
    formatVersion: FORMAT_VERSION,
    guid: 'g'.repeat(22),
    name: '纯文档',
    units: 'SI',
    conventions: CONVENTIONS,
    specializations: [],
    codes: [],
    nextId: 1,
    members: [],
    sections: [],
    materials: [],
    groups: [],
    supports: [],
    patterns: [],
    loadCases: [],
    loadCombinations: [],
    analysisConfig: {
      
      discretization: { segmentsPerMember: 1 },
      assumptions: {
        rigidDiaphragm: false,
        planeSection: true,
        slabInplaneStiffness: false,
      },
    },
  } as const satisfies ProjectDocument

  assert.deepEqual(pure.generate(document), { combinations: [], notes: [], problems: [] })
  assert.equal(calls[0], document, '生成器拿到的就是传入的文档对象，没有任何中间层')
})
