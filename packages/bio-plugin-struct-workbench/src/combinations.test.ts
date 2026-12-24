import assert from 'node:assert/strict'
import { test } from 'node:test'

import { newGuid } from '@building-in-one/bio-sdk'
import {
  CheckRegistry,
  CONVENTIONS,
  CombinationGeneratorRegistryImpl,
  LibraryRegistryImpl,
  MetricRegistry,
  StructSpecializationRegistry,
  StructSolverRegistryImpl,
  documentV8FromCoordinates,
} from '@building-in-one/bio-struct-analysis'
import type {
  CombinationGeneration,
  CombinationGeneratorSpec,
  DocumentLoadCase,
  DocumentLoadCombination,
  DocumentV8CoordinateSource,
  LoadPattern,
  LoadPatternV7,
  ProjectDocumentV8,
  SolveResult,
} from '@building-in-one/bio-struct-analysis'

import type { StructDocumentChangedPayload } from './services.ts'
import { StructWorkbench } from './workbench.ts'
import type { WorkbenchDeps } from './workbench.ts'

/**
 * `generateCombinations` 的**编排语义**（不依赖具体规范）：
 *
 *  - 生成器只吃文档（纯函数），编排层负责校验、重名过滤与写入；
 *  - `problems` 非空 → 一条都不写（原子）；
 *  - 写入是一次 `edit()`：命令栈 +1、一次撤销全撤；
 *  - 重名跳过并如实报告，不覆盖。
 *
 * 具体系数口径在 `bio-plugin-norm-cn/src/combinations.test.ts`；
 * 真机端到端在 norm-cn 的 `combinations.e2e.test.ts`。
 */

/* ─────────────────────────── 夹具 ─────────────────────────── */

function document(overrides: Partial<DocumentV8CoordinateSource> = {}): ProjectDocumentV8 {
  const patterns: readonly LoadPattern[] = [
    { id: 10, name: '恒载', kind: 'dead', loads: [] },
    { id: 11, name: '活载', kind: 'live', loads: [] },
  ]
  const loadCases: readonly DocumentLoadCase[] = [
    { name: '恒载', type: 'linear-static', loads: [{ pattern: '恒载', factor: 1  }], spec: { type: 'linear-static' } },
    { name: '活载', type: 'linear-static', loads: [{ pattern: '活载', factor: 1  }], spec: { type: 'linear-static' } },
  ]
  const source: DocumentV8CoordinateSource = {
    guid: newGuid(),
    name: '自动组合编排测试',
    units: 'SI',
    conventions: CONVENTIONS,
    specializations: [],
    codes: [],
    nextId: 20,
    members: [],
    frameSections: [],
    surfaceSections: [],
    solidSections: [],
    cableSections: [],
    materials: [],
    groups: [],
    patterns,
    loadCases,
    loadCombinations: [],
    analysisConfig: {
      
      discretization: {},
      assumptions: {
        rigidDiaphragm: false,
        planeSection: true,
        slabInplaneStiffness: false,
      },
    },
    ...overrides,
  }
  return documentV8FromCoordinates(source).document
}

function combination(
  name: string,
  kind: DocumentLoadCombination['kind'] = 'linear-add',
): DocumentLoadCombination {
  // v4：组合按工况**名字**索引（没有实体 id）。
  return { name, kind, factors: { 恒载: 1.3, 活载: 1.5 } }
}

function generation(overrides: Partial<CombinationGeneration> = {}): CombinationGeneration {
  return { combinations: [], notes: [], problems: [], ...overrides }
}

/** 一个可控生成器：返回固定结果，或调用时才产出的函数。 */
function stubGenerator(
  id: string,
  produce: CombinationGeneration | (() => CombinationGeneration),
): CombinationGeneratorSpec {
  return {
    id,
    label: `生成器 ${id}`,
    code: 'GB 50068-2018',
    codeVersion: '2018',
    generate: () => (typeof produce === 'function' ? produce() : produce),
  }
}

interface Harness {
  readonly workbench: StructWorkbench
  readonly generators: CombinationGeneratorRegistryImpl
  readonly solvers: StructSolverRegistryImpl
  readonly documentChanged: StructDocumentChangedPayload[]
}

function harness(
  options: { readonly withRegistry?: boolean } = {},
): Harness & { readonly deps: WorkbenchDeps } {
  const documentChanged: StructDocumentChangedPayload[] = []
  const solvers = new StructSolverRegistryImpl()
  const generators = new CombinationGeneratorRegistryImpl()
  const deps: WorkbenchDeps = {
    solvers,
    specializations: new StructSpecializationRegistry(),
    metrics: new MetricRegistry(),
    checks: new CheckRegistry(),
    libraries: new LibraryRegistryImpl(),
    ...(options.withRegistry === false ? {} : { combinationGenerators: generators }),
    emitDocumentChanged: (payload) => {
      documentChanged.push(payload)
    },
    emitResultChanged: () => {},
  }
  const workbench = new StructWorkbench(deps)
  return { workbench, generators, solvers, documentChanged, deps }
}

/** 拿到底层 store（只为断言撤销与命令栈；生产代码里由编排层持有）。 */
function storeOf(workbench: StructWorkbench): Parameters<Parameters<StructWorkbench['edit']>[0]>[0] {
  let store: Parameters<Parameters<StructWorkbench['edit']>[0]>[0] | undefined
  workbench.edit((editable) => {
    store = editable
  })
  if (store === undefined) throw new Error('夹具错误：拿不到 store')
  return store
}

/* ─────────────────────────── 活表 ─────────────────────────── */

test('combinationGenerators()：活的注册表（后登记立即可见，注销后消失）', () => {
  const { workbench, generators } = harness()
  assert.deepEqual(workbench.combinationGenerators(), [])

  const disposable = generators.register(stubGenerator('gb50068-auto', generation()))
  assert.deepEqual(
    workbench.combinationGenerators().map((item) => item.id),
    ['gb50068-auto'],
    '注册表归装配根，编排层看到的是活表',
  )

  disposable()
  assert.deepEqual(workbench.combinationGenerators(), [])
})

/* ─────────────────────────── 写入与撤销 ─────────────────────────── */

test('generateCombinations：写入后组合数正确、id 顺序与生成顺序一致、命令栈只 +1', () => {
  const { workbench, generators, documentChanged } = harness()
  generators.register(
    stubGenerator(
      'gb50068-auto',
      generation({
        combinations: [combination('基本组合 1'), combination('基本组合 2'), combination('标准组合', 'envelope')],
        notes: ['用了常用值'],
      }),
    ),
  )
  workbench.open(document())
  const eventsAfterOpen = documentChanged.length

  const result = workbench.generateCombinations('gb50068-auto')

  const after = workbench.document()
  assert.equal(after.loadCombinations.length, 3)
  assert.deepEqual(
    result.added,
    after.loadCombinations.map((item) => item.name),
    'added 的顺序 = 写进文档的顺序',
  )
  assert.deepEqual(
    after.loadCombinations.map((item) => item.name),
    ['基本组合 1', '基本组合 2', '标准组合'],
  )
  assert.deepEqual(result.skipped, [])
  assert.deepEqual(result.notes, ['用了常用值'], '生成器的 notes 原样转述')
  assert.equal(documentChanged.length, eventsAfterOpen + 1, '一次编辑发一个事件')
  assert.deepEqual(documentChanged.at(-1)?.issues, [])
})

test('generateCombinations：dryRun 只预览不写文档、不占撤销步（B-10）', () => {
  const { workbench, generators, documentChanged } = harness()
  generators.register(
    stubGenerator(
      'gb50068-auto',
      generation({
        combinations: [combination('基本组合 1'), combination('标准组合', 'envelope')],
        notes: ['预览说明'],
      }),
    ),
  )
  workbench.open(document())
  const eventsAfterOpen = documentChanged.length
  const before = workbench.document().loadCombinations.map((item) => item.name)

  const preview = workbench.generateCombinations('gb50068-auto', { dryRun: true })

  assert.equal(preview.dryRun, true)
  assert.deepEqual(preview.added, ['基本组合 1', '标准组合'], 'added 是"将要写入"的组合')
  assert.deepEqual(preview.notes, ['预览说明'])
  assert.deepEqual(
    workbench.document().loadCombinations.map((item) => item.name),
    before,
    'dryRun 不能改文档',
  )
  assert.equal(documentChanged.length, eventsAfterOpen, 'dryRun 不发编辑事件、不占撤销步')

  // 预览之后真正 apply：写入同一批组合，返回体不带 dryRun。
  const applied = workbench.generateCombinations('gb50068-auto')
  assert.equal(applied.dryRun, undefined)
  assert.deepEqual(
    workbench.document().loadCombinations.map((item) => item.name),
    ['基本组合 1', '标准组合'],
  )
})

test('generateCombinations：一次 undo 把整套组合与 nextId 一起撤销', () => {
  const { workbench, generators } = harness()
  generators.register(
    stubGenerator(
      'gb50068-auto',
      generation({
        combinations: [combination('基本组合 1'), combination('基本组合 2'), combination('标准组合', 'envelope')],
      }),
    ),
  )
  workbench.open(document())
  const before = workbench.document()

  workbench.generateCombinations('gb50068-auto')
  assert.equal(workbench.document().loadCombinations.length, 3)

  const store = storeOf(workbench)
  store.undo()
  assert.deepEqual(workbench.document().loadCombinations, before.loadCombinations, '一次撤销全撤')
  assert.equal(workbench.document().nextId, before.nextId, 'id 计数器不留空洞')
})

/* ─────────────────────────── 重名跳过 ─────────────────────────── */

test('重名：与文档已有组合同名 → 跳过并报告，其余照常写入', () => {
  const existing: DocumentLoadCombination = {
    name: '基本组合',
    kind: 'linear-add',
    factors: { 恒载: 1.2 },
  }
  const { workbench, generators } = harness()
  generators.register(
    stubGenerator(
      'gb50068-auto',
      generation({ combinations: [combination('基本组合'), combination('标准组合', 'envelope')] }),
    ),
  )
  workbench.open(document({ loadCombinations: [existing] }))

  const result = workbench.generateCombinations('gb50068-auto')

  const after = workbench.document()
  assert.equal(after.loadCombinations.length, 2, '已有 1 条 + 新写入 1 条')
  assert.deepEqual(
    after.loadCombinations.map((item) => item.name),
    ['基本组合', '标准组合'],
    '同名已有组合不能被覆盖',
  )
  assert.equal(result.added.length, 1)
  assert.deepEqual(result.skipped.map((skip) => skip.name), ['基本组合'])
  assert.match(result.skipped[0]?.reason ?? '', /已有同名组合/)
  assert.match(result.skipped[0]?.reason ?? '', /同名会互相覆盖/)
})

test('重名：生成器同一批里给出两条同名组合 → 只保留第一条，其余跳过并报告', () => {
  const { workbench, generators } = harness()
  generators.register(
    stubGenerator(
      'gb50068-auto',
      generation({ combinations: [combination('重复名'), combination('重复名'), combination('另一条')] }),
    ),
  )
  workbench.open(document())

  const result = workbench.generateCombinations('gb50068-auto')

  assert.deepEqual(
    workbench.document().loadCombinations.map((item) => item.name),
    ['重复名', '另一条'],
  )
  assert.equal(result.added.length, 2)
  assert.deepEqual(result.skipped.map((skip) => skip.name), ['重复名'])
  assert.match(result.skipped[0]?.reason ?? '', /两条同名组合/)
})

/* ─────────────────────────── 原子性 ─────────────────────────── */

test('problems 非空 → 一条都不写、不占撤销步、不发编辑事件（原子）', () => {
  const { workbench, generators, documentChanged } = harness()
  generators.register(
    stubGenerator(
      'gb50068-auto',
      generation({
        // 即使同时给了可写的组合，problems 也意味着"整体不可用"。
        combinations: [combination('本不该写入')],
        problems: ['没有任何恒载样式', '没有可变荷载样式'],
      }),
    ),
  )
  workbench.open(document())
  const store = storeOf(workbench)
  const before = workbench.document()
  const eventsAfterOpen = documentChanged.length
  const commandsBefore = store.commands.size

  assert.throws(
    () => workbench.generateCombinations('gb50068-auto'),
    (error: unknown) => {
      const message = error instanceof Error ? error.message : String(error)
      assert.match(message, /无法生成组合/)
      assert.match(message, /没有任何恒载样式/)
      assert.match(message, /没有可变荷载样式/)
      assert.match(message, /未写入任何组合/)
      return true
    },
  )

  assert.deepEqual(workbench.document().loadCombinations, before.loadCombinations)
  assert.equal(workbench.document().nextId, before.nextId)
  assert.equal(store.commands.size, commandsBefore, '拒绝写入不占撤销步')
  assert.equal(documentChanged.length, eventsAfterOpen, '文档没变就不该发编辑事件')
})

test('生成器抛异常 → 包装成可操作错误，文档一条都不动', () => {
  const { workbench, generators } = harness()
  generators.register(
    stubGenerator('gb50068-auto', () => {
      throw new Error('内部错误')
    }),
  )
  workbench.open(document())
  const before = workbench.document()

  assert.throws(
    () => workbench.generateCombinations('gb50068-auto'),
    /在 generate 中抛错：内部错误.*纯函数、不抛业务异常/s,
  )
  assert.deepEqual(workbench.document().loadCombinations, before.loadCombinations)
  assert.equal(workbench.document().nextId, before.nextId)
})

test('生成器返回值不合契约（工况悬空 / NaN）→ 整体拒绝，错误一次列全', () => {
  const { workbench, generators } = harness()
  generators.register(
    stubGenerator(
      'gb50068-auto',
      generation({
        combinations: [
          { name: '悬空', kind: 'linear-add', factors: { 不存在: 1 } },
          { name: 'NaN', kind: 'linear-add', factors: { 恒载: Number.NaN } },
        ],
      }),
    ),
  )
  workbench.open(document())
  const before = workbench.document()

  assert.throws(
    () => workbench.generateCombinations('gb50068-auto'),
    (error: unknown) => {
      const message = error instanceof Error ? error.message : String(error)
      assert.match(message, /不符合契约/)
      assert.match(message, /指向的工况不在文档里/)
      assert.match(message, /有限数值/)
      return true
    },
  )
  assert.deepEqual(workbench.document().loadCombinations, before.loadCombinations)
})

test('没有可写入的组合（全被跳过）→ 不发事件、不占撤销步', () => {
  const existing: DocumentLoadCombination = {
    name: '唯一组合',
    kind: 'linear-add',
    factors: { 恒载: 1.2 },
  }
  const { workbench, generators, documentChanged } = harness()
  generators.register(
    stubGenerator('gb50068-auto', generation({ combinations: [combination('唯一组合')] })),
  )
  workbench.open(document({ loadCombinations: [existing] }))
  const store = storeOf(workbench)
  const eventsAfterOpen = documentChanged.length
  const commandsBefore = store.commands.size

  const result = workbench.generateCombinations('gb50068-auto')

  assert.deepEqual(result.added, [])
  assert.equal(result.skipped.length, 1)
  assert.equal(store.commands.size, commandsBefore)
  assert.equal(documentChanged.length, eventsAfterOpen)
})

/* ─────────────────────────── 取生成器 / 装配 ─────────────────────────── */

test('未登记的 generatorId → 可操作错误，列出已登记生成器', () => {
  const { workbench, generators } = harness()
  generators.register(stubGenerator('gb50068-auto', generation()))
  workbench.open(document())

  assert.throws(
    () => workbench.generateCombinations('gb50068-typo'),
    (error: unknown) => {
      const message = error instanceof Error ? error.message : String(error)
      assert.match(message, /组合生成器 "gb50068-typo" 未登记/)
      assert.match(message, /"gb50068-auto"（生成器 gb50068-auto，GB 50068-2018）/)
      assert.match(message, /bio-plugin-norm-cn/)
      return true
    },
  )
})

test('装配没提供生成器注册表 → 显式失败，而不是"0 个生成器"的空结果', () => {
  const { workbench } = harness({ withRegistry: false })
  workbench.open(document())

  assert.deepEqual(workbench.combinationGenerators(), [])
  assert.throws(
    () => workbench.generateCombinations('gb50068-auto'),
    /没有提供自动组合生成器注册表/,
  )
})

/* ─────────────────────────── 纯函数边界 ─────────────────────────── */

test('生成器拿到的是深副本：即使偷改传入文档也碰不到仓库', () => {
  const { workbench, generators } = harness()
  let received: ProjectDocumentV8 | undefined
  generators.register({
    id: 'mutating',
    label: '会偷改的小坏蛋',
    code: 'TEST',
    codeVersion: '0',
    generate: (doc) => {
      received = doc
      // 故意违反契约：往传入文档里塞一个样式。编排层用深副本隔开，
      // 这个 bug 不该把命令栈里的文档改坏。
      ;(doc.patterns as LoadPatternV7[]).push({ id: 99, name: '偷加的', kind: 'dead', loads: [] })
      return generation({ combinations: [combination('合法组合')] })
    },
  })
  workbench.open(document())
  const before = workbench.document()

  const result = workbench.generateCombinations('mutating')

  assert.equal(result.added.length, 1)
  assert.equal(received?.patterns.length, 3, '生成器确实改到了它拿到的那份副本')
  assert.equal(workbench.document().patterns.length, 2, '仓库文档不受影响')
  assert.deepEqual(
    workbench.document().patterns.map((item) => item.id),
    before.patterns.map((item) => item.id),
  )
})

test('生成器只吃当前文档：name / patterns / loadCases 都是文档里的值', () => {
  const { workbench, generators } = harness()
  let seen: { name: string; patternIds: number[]; caseNames: string[] } | undefined
  generators.register({
    id: 'inspector',
    label: '检查器',
    code: 'TEST',
    codeVersion: '0',
    generate: (doc) => {
      seen = {
        name: doc.name,
        patternIds: doc.patterns.map((item) => item.id),
        caseNames: doc.loadCases.map((item) => item.name),
      }
      return generation()
    },
  })
  workbench.open(document({ name: '我的工程' }))

  workbench.generateCombinations('inspector')

  assert.deepEqual(seen, { name: '我的工程', patternIds: [10, 11], caseNames: ['恒载', '活载'] })
})

/* ─────────────────────────── 计算中拒绝 ─────────────────────────── */

test('计算进行中拒绝生成组合：运行期间文档必须保持不变', async () => {
  const { workbench, generators, solvers } = harness()
  generators.register(
    stubGenerator('gb50068-auto', generation({ combinations: [combination('基本组合')] })),
  )
  workbench.open(document())

  let release: (() => void) | undefined
  solvers.register({
    solverId: 'slow',
    solverVersion: '0.0.0-test',
    supportedTypes: ['frame3d'],
    solve: () =>
      new Promise<SolveResult>((resolve) => {
        release = () => {
          resolve({
            cases: {},
            combinations: {},
            statuses: {},
            problems: {},
            provenance: {
              solverId: 'slow',
              solverVersion: '0.0.0-test',
              inputHash: 'slow',
              elementTypes: ['frame3d'],
              timestamp: new Date(0).toISOString(),
            },
          })
        }
      }),
  })

  const running = workbench.run()
  try {
    assert.throws(
      () => workbench.generateCombinations('gb50068-auto'),
      /生成荷载组合被拒绝：正在计算/,
    )
    assert.deepEqual(workbench.document().loadCombinations, [])
  } finally {
    if (release === undefined) throw new Error('夹具错误：求解器没有被调用')
    release()
  }
  await running
})
