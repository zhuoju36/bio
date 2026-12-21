import assert from 'node:assert/strict'
import { test } from 'node:test'

import { newGuid } from '@building-in-one/bio-core'

import {
  CONVENTIONS,
  FORMAT_VERSION_COORDINATE,
  StructSpecializationRegistry,
} from './index.ts'
import type {
  DocumentLoadCase,
  DocumentLoadCombination,
  DocumentValidationReport,
  ProjectDocument,
} from './index.ts'
import { validateForAnalysis, validateProjectDocument } from './validate-document.ts'

/**
 * **v4 工况规则**的校验单测（ADR-0024 §1–§4）。
 *
 * 每条规则至少一正一反：正例证明"合法文档不被误杀"（校验器最容易犯的错是
 * 把能算的模型拦下来），反例证明"错误真的能被检出"。错误码与文案都是契约，
 * 所以断言错误码、以及文案里必须出现的可操作信息。
 */

const REGISTRIES = { specializations: new StructSpecializationRegistry() }

function baseDocument(
  loadCases: readonly DocumentLoadCase[],
  loadCombinations: readonly DocumentLoadCombination[] = [],
): ProjectDocument {
  return {
    formatVersion: FORMAT_VERSION_COORDINATE,
    guid: newGuid(),
    name: '工况校验夹具',
    units: 'SI',
    conventions: CONVENTIONS,
    specializations: [],
    codes: [],
    nextId: 10,
    members: [
      {
        id: 1,
        kind: 'frame',
        name: 'C1',
        sectionId: 2,
        materialId: 3,
        points: [
          [0, 0, 0],
          [0, 0, 4],
        ],
      },
    ],
    frameSections: [{ id: 2, name: '柱 400×400', shape: 'rect', params: { b: 0.4, h: 0.4 } }],
    surfaceSections: [],
    materials: [{ id: 3, name: 'C30', kind: 'concrete', E: 3.0e10, density: 2500 }],
    groups: [],
    supports: [
      { id: 4, target: { kind: 'member-end', member: 1, end: 'i' }, preset: 'fixed' },
    ],
    patterns: [
      {
        id: 5,
        name: '恒载',
        kind: 'dead',
        selfWeightMultiplier: 1,
        loads: [{ kind: 'line', member: 1, direction: 'local-v', q: -30_000 }],
      },
      {
        id: 6,
        name: '活载',
        kind: 'live',
        loads: [{ kind: 'line', member: 1, direction: 'local-v', q: -10_000 }],
      },
    ],
    loadCases,
    loadCombinations,
    analysisConfig: {
      discretization: {},
      assumptions: { rigidDiaphragm: false, planeSection: true, slabInplaneStiffness: false },
    },
  }
}

function linearCase(name: string, continuesFrom?: string): DocumentLoadCase {
  return {
    name,
    type: 'linear-static',
    loads: [{ pattern: '恒载', factor: 1 }],
    ...(continuesFrom === undefined ? {} : { continuesFrom }),
    spec: { type: 'linear-static' },
  }
}

function nonlinearCase(name: string, continuesFrom?: string): DocumentLoadCase {
  return {
    name,
    type: 'nonlinear-static',
    loads: [{ pattern: '恒载', factor: 1 }],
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

function timeHistoryCase(
  name: string,
  options: {
    linearity?: 'linear' | 'nonlinear'
    method?: 'modal' | 'direct'
    modalCase?: string
    continuesFrom?: string
    dt?: number
    steps?: number
  } = {},
): DocumentLoadCase {
  const method = options.method ?? 'direct'
  return {
    name,
    type: 'time-history',
    ...(options.continuesFrom === undefined ? {} : { continuesFrom: options.continuesFrom }),
    spec: {
      type: 'time-history',
      linearity: options.linearity ?? 'linear',
      method,
      ...(options.modalCase === undefined ? {} : { modalCase: options.modalCase }),
      dt: options.dt ?? 0.01,
      steps: options.steps ?? 100,
      loads: [{ target: { member: 1, end: 'j' }, dof: 0, kind: 'const', a: 1000 }],
    },
  }
}

function modalCase(name: string, numModes = 10): DocumentLoadCase {
  return {
    name,
    type: 'modal',
    spec: { type: 'modal', numModes, massSource: 'dead', method: 'eigen' },
  }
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
          { period: 0.1, value: 1 },
          { period: 1, value: 0.2 },
        ],
      },
    },
  }
}

function bucklingCase(name: string, referenceCase: string): DocumentLoadCase {
  return { name, type: 'buckling', spec: { type: 'buckling', numModes: 3, referenceCase } }
}

function codesOf(report: DocumentValidationReport): string[] {
  return report.issues.filter((issue) => issue.severity === 'error').map((issue) => issue.code)
}

function assertOk(report: DocumentValidationReport, context: string): void {
  assert.equal(report.ok, true, `${context}：不应有 error，实际 ${JSON.stringify(codesOf(report))}`)
}

function assertHasError(
  report: DocumentValidationReport,
  code: string,
  context: string,
): void {
  assert.equal(report.ok, false, `${context}：应当被拒绝`)
  assert.ok(
    report.issues.some((issue) => issue.code === code && issue.severity === 'error'),
    `${context}：应报 ${code}，实际 ${JSON.stringify(report.issues.map((issue) => issue.code))}`,
  )
}

/* ── 规则 1：类型白名单；NOT_IMPLEMENTED 保存允许、分析拒绝 ────────── */

test('R1 正例：已实现的 7 类工况（各自合法参数）通过保存级校验', () => {
  // 施工阶段可与**标准** nonlinear-static 共存（后者用于选择非线性阶段），
  // 但不能与模态 / 屈曲 / 时程 / 反应谱 / 弧长等其它分析主体共存；因此把
  // 独立分析工况与施工阶段分开验证。
  const staged: DocumentLoadCase = {
    name: '施工',
    type: 'staged-construction',
    spec: {
      type: 'staged-construction',
      stages: [{ name: '一次建成', activates: [1], loads: [{ pattern: '恒载', factor: 1 }] }],
    },
  }
  assertOk(
    validateProjectDocument(
      baseDocument([
        linearCase('恒载工况'),
        nonlinearCase('推覆'),
        modalCase('模态'),
        spectrumCase('反应谱', '模态'),
        bucklingCase('屈曲', '恒载工况'),
        timeHistoryCase('时程'),
      ]),
      REGISTRIES,
    ),
    '6 类非阶段工况',
  )
  assertOk(
    validateProjectDocument(baseDocument([staged]), REGISTRIES),
    '施工阶段工况（单独）',
  )
})

test('R1 反例：未知工况类型被检出（即便 spec 形状看着像）', () => {
  const bad = {
    name: '怪工况',
    type: 'p-delta',
    loads: [{ pattern: '恒载', factor: 1 }],
    spec: { type: 'p-delta' },
  } as unknown as DocumentLoadCase
  const report = validateProjectDocument(baseDocument([bad]), REGISTRIES)
  assertHasError(report, 'case-type-unknown', '未知类型')
})

test('R1：NOT_IMPLEMENTED 类型保存时只 warning、分析时 error（两级校验）', () => {
  const moving: DocumentLoadCase = { name: '移动', type: 'moving-load', spec: { type: 'moving-load' } }
  const document = baseDocument([linearCase('恒载工况'), moving])

  const save = validateProjectDocument(document, REGISTRIES)
  assertOk(save, '保存级：未实现类型应允许')
  assert.ok(
    save.issues.some((issue) => issue.code === 'case-type-not-implemented'),
    '保存级应给出"尚未实现"的 warning',
  )

  const analysis = validateForAnalysis(document, REGISTRIES)
  assertHasError(analysis, 'case-type-not-implemented-analysis', '分析级：未实现类型必须拒绝')
})

/* ── 规则 2：continuesFrom 的引用 / 自指 / 环 ─────────────────────── */

test('R2 正例：续算链指向存在的前置工况，保存级通过', () => {
  const document = baseDocument([nonlinearCase('A'), nonlinearCase('B', 'A')])
  assertOk(validateProjectDocument(document, REGISTRIES), '合法续算链')
})

test('R2 反例：continuesFrom 指向不存在的工况', () => {
  const report = validateProjectDocument(
    baseDocument([nonlinearCase('A'), nonlinearCase('B', '不存在')]),
    REGISTRIES,
  )
  assertHasError(report, 'case-continues-from-missing', '悬空续算')
})

test('R2 反例：continuesFrom 指向自己', () => {
  const report = validateProjectDocument(baseDocument([nonlinearCase('A', 'A')]), REGISTRIES)
  assertHasError(report, 'case-continues-from-self', '自指续算')
})

test('R2 反例：续算成环（A→B→C→A）在环上每条工况各报一次', () => {
  const report = validateProjectDocument(
    baseDocument([nonlinearCase('A', 'C'), nonlinearCase('B', 'A'), nonlinearCase('C', 'B')]),
    REGISTRIES,
  )
  const cycleErrors = report.issues.filter((issue) => issue.code === 'case-continues-from-cycle')
  assert.equal(cycleErrors.length, 3)
})

/* ── 规则 3：续算合法性（ADR §3 表） ──────────────────────────────── */

test('R3 正例：线性静力 ↔ 线性静力 续算是合法链（P4：累计荷载 + 一次线性求解）', () => {
  // 线性链是 P4 真正支持的两类链之一：每一步 = 累计荷载下的一次线性求解，
  // 与"一次加载到终态"逐位等价（ADR-0024 §5 对拍①）。所以校验器不能拦它。
  const document = baseDocument([linearCase('A'), linearCase('B', 'A')])
  assertOk(validateProjectDocument(document, REGISTRIES), '线性静力续算链')
  assertOk(validateForAnalysis(document, REGISTRIES), '线性静力续算链（分析级放行）')
})

test('R3 反例：线性静力不能从非线性静力续算（类型不兼容）', () => {
  const report = validateProjectDocument(
    baseDocument([nonlinearCase('A'), linearCase('B', 'A')]),
    REGISTRIES,
  )
  assertHasError(report, 'case-continues-from-type-incompatible', '线性静力接非线性前置')
})

test('R3 反例：p-Δ / 弧长带 continuesFrom → error（不是可继续加载的增量状态）', () => {
  const nonlinearDocument = (solution: 'p-delta' | 'arc-length'): ProjectDocument =>
    baseDocument([
      {
        name: 'A',
        type: 'nonlinear-static',
        loads: [{ pattern: '恒载', factor: 1 }],
        spec: {
          type: 'nonlinear-static',
          numSteps: 10,
          tolerance: 1e-6,
          maxIterations: 20,
          loadApplication: 'full',
          solution,
          ...(solution === 'p-delta'
            ? { pDelta: { maxIterations: 20, tolerance: 1e-6 } }
            : { arcLength: { steps: 20, maxIterations: 20, tolerance: 1e-6, firstLambda: 0.1 } }),
        },
      },
      nonlinearCase('B', 'A'),
    ])
  // 前置是 p-Δ / 弧长：末态是"一次加载到参考荷载"的终态，没有可继承的增量状态。
  assertHasError(
    validateProjectDocument(nonlinearDocument('p-delta'), REGISTRIES),
    'case-continues-from-type-incompatible',
    '从 p-Δ 续算',
  )
  assertHasError(
    validateProjectDocument(nonlinearDocument('arc-length'), REGISTRIES),
    'case-continues-from-type-incompatible',
    '从弧长法续算',
  )
  // 自身是 p-Δ 并声明续算：直接拒绝。
  const selfPdelta = baseDocument([
    nonlinearCase('A'),
    {
      name: 'B',
      type: 'nonlinear-static',
      loads: [{ pattern: '恒载', factor: 1 }],
      continuesFrom: 'A',
      spec: {
        type: 'nonlinear-static',
        numSteps: 10,
        tolerance: 1e-6,
        maxIterations: 20,
        loadApplication: 'full',
        solution: 'p-delta',
        pDelta: { maxIterations: 20, tolerance: 1e-6 },
      },
    },
  ])
  assertHasError(
    validateProjectDocument(selfPdelta, REGISTRIES),
    'case-continues-from-not-allowed',
    'p-Δ 工况声明续算',
  )
})

test('R3 反例：线性时程带 continuesFrom → error（不许靠定义保证）', () => {
  // 线性时程从零开始：显式 linearity: 'linear' + continuesFrom 必须被拒绝。
  const linearFromStatic = validateProjectDocument(
    baseDocument([
      linearCase('恒载工况'),
      timeHistoryCase('线性时程', {
        linearity: 'linear',
        method: 'direct',
        continuesFrom: '恒载工况',
      }),
    ]),
    REGISTRIES,
  )
  assertHasError(
    linearFromStatic,
    'case-continues-from-linear-time-history',
    '线性时程续算',
  )

  // 非线性 FNA 接线性静力同样是类型不兼容（前置必须是非线性工况）。
  const fnaFromStatic = validateProjectDocument(
    baseDocument([
      linearCase('恒载工况'),
      modalCase('模态'),
      timeHistoryCase('FNA', {
        linearity: 'nonlinear',
        method: 'modal',
        modalCase: '模态',
        continuesFrom: '恒载工况',
      }),
    ]),
    REGISTRIES,
  )
  assertHasError(fnaFromStatic, 'case-continues-from-type-incompatible', 'FNA 接线性静力')
})

test('R3 反例：从线性静力末态续算非线性（类型不兼容）', () => {
  const report = validateProjectDocument(
    baseDocument([linearCase('A'), nonlinearCase('B', 'A')]),
    REGISTRIES,
  )
  // 前置是线性静力：既触发"前置类型不兼容"，也被"续算链不能从线性起"覆盖；
  // 断言必须出现的那个码，避免测试对措辞过度敏感。
  assertHasError(report, 'case-continues-from-type-incompatible', '不兼容续算')
})

test('R3 正例：非线性静力 ↔ 直接积分时程任意串联；反例：FNA 的 modalCase 必须一致', () => {
  const legal = baseDocument([
    nonlinearCase('A'),
    timeHistoryCase('B', { linearity: 'nonlinear', continuesFrom: 'A' }),
    nonlinearCase('C', 'A'),
  ])
  assertOk(validateProjectDocument(legal, REGISTRIES), '非线性 ↔ 直接积分时程')

  const mismatch = validateProjectDocument(
    baseDocument([
      modalCase('模态1'),
      modalCase('模态2'),
      timeHistoryCase('FNA1', { linearity: 'nonlinear', method: 'modal', modalCase: '模态1' }),
      timeHistoryCase('FNA2', {
        linearity: 'nonlinear',
        method: 'modal',
        modalCase: '模态2',
        continuesFrom: 'FNA1',
      }),
    ]),
    REGISTRIES,
  )
  assertHasError(mismatch, 'case-continues-from-fna-mismatch', 'FNA modalCase 不一致')
})

/* ── A：非线性静力的求解策略（p-delta / arc-length / pushover） ────── */

test('A 正例：四种 solution 及对应参数块都通过保存级校验', () => {
  const withSolution = (
    solution: 'standard' | 'p-delta' | 'arc-length' | 'displacement-control',
  ): DocumentLoadCase => ({
    name: `推覆-${solution}`,
    type: 'nonlinear-static',
    loads: [{ pattern: '恒载', factor: 1 }],
    spec: {
      type: 'nonlinear-static',
      numSteps: 10,
      tolerance: 1e-6,
      maxIterations: 20,
      loadApplication: 'full',
      solution,
      ...(solution === 'p-delta'
        ? { pDelta: { maxIterations: 30, tolerance: 1e-5 } }
        : {}),
      ...(solution === 'arc-length'
        ? { arcLength: { steps: 100, maxIterations: 50, tolerance: 1e-8, firstLambda: 0.1 } }
        : {}),
      ...(solution === 'displacement-control'
        ? { displacementControl: { targetDisplacement: 0.1, steps: 50 } }
        : {}),
    },
  })
  const document = baseDocument([
    withSolution('standard'),
    withSolution('p-delta'),
    withSolution('arc-length'),
    withSolution('displacement-control'),
  ])
  assertOk(validateProjectDocument(document, REGISTRIES), '四种求解策略')
})

test('A 反例：未知 solution / 非法策略参数被检出；参数用错策略只 warning', () => {
  const badSolution = {
    name: '怪策略',
    type: 'nonlinear-static',
    loads: [{ pattern: '恒载', factor: 1 }],
    spec: {
      type: 'nonlinear-static',
      numSteps: 10,
      tolerance: 1e-6,
      maxIterations: 20,
      loadApplication: 'full',
      solution: 'magic',
    },
  } as unknown as DocumentLoadCase
  assertHasError(
    validateProjectDocument(baseDocument([badSolution]), REGISTRIES),
    'case-field-invalid',
    '未知 solution',
  )

  const badArc = {
    name: '坏弧长',
    type: 'nonlinear-static',
    loads: [{ pattern: '恒载', factor: 1 }],
    spec: {
      type: 'nonlinear-static',
      numSteps: 10,
      tolerance: 1e-6,
      maxIterations: 20,
      loadApplication: 'full',
      solution: 'arc-length',
      arcLength: { steps: 0, maxIterations: 50, tolerance: 1e-8, firstLambda: 0.1 },
    },
  } as unknown as DocumentLoadCase
  assertHasError(
    validateProjectDocument(baseDocument([badArc]), REGISTRIES),
    'case-field-invalid',
    '弧长法 steps=0',
  )

  const unusedParam = {
    name: '参数用错策略',
    type: 'nonlinear-static',
    loads: [{ pattern: '恒载', factor: 1 }],
    spec: {
      type: 'nonlinear-static',
      numSteps: 10,
      tolerance: 1e-6,
      maxIterations: 20,
      loadApplication: 'full',
      solution: 'standard',
      arcLength: { steps: 100, maxIterations: 50, tolerance: 1e-8, firstLambda: 0.1 },
    },
  } as unknown as DocumentLoadCase
  const report = validateProjectDocument(baseDocument([unusedParam]), REGISTRIES)
  assertOk(report, '参数用错策略不应阻断打开')
  assert.ok(
    report.issues.some((issue) => issue.code === 'case-solution-param-unused'),
    '必须让用户看到"这份参数不生效"',
  )
})

/* ── B：时程的线性 / 非线性是显式字段 ───────────────────────────── */

test('B 正例：线性时程（不带续算）与非线性直接积分时程都通过', () => {
  assertOk(
    validateProjectDocument(
      baseDocument([timeHistoryCase('线性时程', { linearity: 'linear', method: 'direct' })]),
      REGISTRIES,
    ),
    '线性时程',
  )
  assertOk(
    validateProjectDocument(
      baseDocument([
        nonlinearCase('A'),
        timeHistoryCase('非线性时程', { linearity: 'nonlinear', method: 'direct', continuesFrom: 'A' }),
      ]),
      REGISTRIES,
    ),
    '非线性直接积分续算',
  )
})

test('B 反例：续算必须显式声明 nonlinear（linear 一律拒绝，无论方法）', () => {
  for (const method of ['modal', 'direct'] as const) {
    const report = validateProjectDocument(
      baseDocument([
        nonlinearCase('A'),
        timeHistoryCase('线性时程', { linearity: 'linear', method, continuesFrom: 'A' }),
      ]),
      REGISTRIES,
    )
    assertHasError(
      report,
      'case-continues-from-linear-time-history',
      `linearity=linear + method=${method}`,
    )
  }
})

/* ── 规则 4：modalCase / referenceCase 必须存在且类型正确 ────────── */

test('R4 正例：反应谱 → 模态、屈曲 → 静力、模态时程 → 模态，引用正确时通过', () => {
  const document = baseDocument([
    linearCase('恒载工况'),
    modalCase('模态'),
    spectrumCase('反应谱', '模态'),
    bucklingCase('屈曲', '恒载工况'),
    timeHistoryCase('FNA', { linearity: 'nonlinear', method: 'modal', modalCase: '模态' }),
  ])
  assertOk(validateProjectDocument(document, REGISTRIES), '正确的依赖引用')
})

test('R4 反例：反应谱的 modalCase 缺失 / 指向非模态工况', () => {
  const missing = validateProjectDocument(
    baseDocument([linearCase('恒载工况'), spectrumCase('反应谱', '不存在')]),
    REGISTRIES,
  )
  assertHasError(missing, 'case-reference-missing', '反应谱 modalCase 缺失')

  const wrongType = validateProjectDocument(
    baseDocument([linearCase('恒载工况'), spectrumCase('反应谱', '恒载工况')]),
    REGISTRIES,
  )
  assertHasError(wrongType, 'case-reference-type-invalid', '反应谱 modalCase 不是模态')
})

test('R4 反例：屈曲的 referenceCase 缺失 / 指向模态工况', () => {
  const missing = validateProjectDocument(
    baseDocument([linearCase('恒载工况'), bucklingCase('屈曲', '不存在')]),
    REGISTRIES,
  )
  assertHasError(missing, 'case-reference-missing', '屈曲 referenceCase 缺失')

  const wrongType = validateProjectDocument(
    baseDocument([linearCase('恒载工况'), modalCase('模态'), bucklingCase('屈曲', '模态')]),
    REGISTRIES,
  )
  assertHasError(wrongType, 'case-reference-type-invalid', '屈曲 referenceCase 不是静力工况')
})

test('R4 反例：模态叠加时程缺 modalCase', () => {
  const report = validateProjectDocument(
    baseDocument([timeHistoryCase('FNA', { linearity: 'nonlinear', method: 'modal' })]),
    REGISTRIES,
  )
  assertHasError(report, 'case-reference-missing', 'FNA 缺 modalCase')
})

/* ── 规则 5：阶数 / 步长 / 步数的数值约束 ─────────────────────────── */

test('R5 正例：numModes=1 与 200 都合法；反例：0 / 201 / 小数 / 非数', () => {
  assertOk(
    validateProjectDocument(baseDocument([modalCase('m1', 1), modalCase('m200', 200)]), REGISTRIES),
    '合法阶数边界',
  )
  for (const numModes of [0, 201, 1.5, Number.NaN]) {
    const report = validateProjectDocument(baseDocument([modalCase('m', numModes)]), REGISTRIES)
    assertHasError(report, 'case-field-invalid', `numModes=${String(numModes)}`)
  }
})

test('R5 正例：dt=0.01、steps=100；反例：dt≤0 / 非有限；steps 非正整数', () => {
  assertOk(
    validateProjectDocument(baseDocument([timeHistoryCase('时程')]), REGISTRIES),
    '合法时程参数',
  )
  assertHasError(
    validateProjectDocument(
      baseDocument([timeHistoryCase('时程', { dt: 0 })]),
      REGISTRIES,
    ),
    'case-field-invalid',
    'dt=0',
  )
  assertHasError(
    validateProjectDocument(
      baseDocument([timeHistoryCase('时程', { steps: 0 })]),
      REGISTRIES,
    ),
    'case-field-invalid',
    'steps=0',
  )
})

/* ── 规则 6：组合种类与工况类型 ──────────────────────────────────── */

test('R6 正例：linear-add 引用线性/反应谱工况、envelope 跨静力类型、srss 引用模态都通过', () => {
  const document = baseDocument(
    [linearCase('恒载工况'), nonlinearCase('推覆'), modalCase('模态'), spectrumCase('反应谱', '模态')],
    [
      { name: '线性叠加', kind: 'linear-add', factors: { 恒载工况: 1.2 } },
      { name: '反应谱叠加', kind: 'linear-add', factors: { 反应谱: 1, 恒载工况: 0.2 } },
      { name: '包络', kind: 'envelope', factors: { 恒载工况: 1, 推覆: 1 } },
      { name: '平方和', kind: 'srss', factors: { 模态: 1 } },
    ],
  )
  assertOk(validateProjectDocument(document, REGISTRIES), '合法的组合种类组合')
})

test('R6 反例：absolute-add / envelope / srss 引用反应谱 → error（ADR-0075）', () => {
  for (const kind of ['absolute-add', 'envelope', 'srss'] as const) {
    const report = validateProjectDocument(
      baseDocument(
        [modalCase('模态'), spectrumCase('反应谱', '模态')],
        [{ name: '错', kind, factors: { 反应谱: 1 } }],
      ),
      REGISTRIES,
    )
    assertHasError(
      report,
      'combination-response-spectrum-not-linear-add',
      `${kind} 引用 RSA`,
    )
  }
})

test('反应谱方向系数为负 → error（文档层，ADR-0075）', () => {
  const base = spectrumCase('反应谱', '模态')
  const withNegative = {
    ...base,
    spec: {
      ...base.spec,
      directions: [
        {
          dir: 0,
          factor: -1,
          spectrum: {
            kind: 'inline',
            valueKind: 'acceleration',
            points: [
              { period: 0.1, value: 1 },
              { period: 1, value: 0.2 },
            ],
          },
        },
      ],
    },
  } as unknown as DocumentLoadCase
  const report = validateProjectDocument(
    baseDocument([modalCase('模态'), withNegative]),
    REGISTRIES,
  )
  assertHasError(report, 'case-spectrum-factor-negative', '负方向系数')
})

test('R6 反例：linear-add 引用非线性 / 时程工况 → error', () => {
  const report = validateProjectDocument(
    baseDocument(
      [nonlinearCase('推覆')],
      [{ name: '错', kind: 'linear-add', factors: { 推覆: 1 } }],
    ),
    REGISTRIES,
  )
  assertHasError(report, 'combination-linear-add-nonlinear', 'linear-add 引用非线性')
})

test('R6 反例：srss 引用线性静力工况 → error', () => {
  const report = validateProjectDocument(
    baseDocument(
      [linearCase('恒载工况')],
      [{ name: '错', kind: 'srss', factors: { 恒载工况: 1 } }],
    ),
    REGISTRIES,
  )
  assertHasError(report, 'combination-srss-non-conservative', 'srss 引用静力')
})

test('R6 反例：组合引用不存在的工况 / 系数非有限 / 空 factors', () => {
  const missing = validateProjectDocument(
    baseDocument([linearCase('恒载工况')], [{ name: 'c', kind: 'linear-add', factors: { 没有: 1 } }]),
    REGISTRIES,
  )
  assertHasError(missing, 'combination-case-missing', '组合引用悬空工况')

  const badFactor = validateProjectDocument(
    baseDocument(
      [linearCase('恒载工况')],
      [{ name: 'c', kind: 'linear-add', factors: { 恒载工况: Number.NaN } }],
    ),
    REGISTRIES,
  )
  assertHasError(badFactor, 'combination-factor-invalid', '组合系数 NaN')

  const empty = validateProjectDocument(
    baseDocument([linearCase('恒载工况')], [{ name: 'c', kind: 'linear-add', factors: {} }]),
    REGISTRIES,
  )
  assertHasError(empty, 'combination-factors-empty', '空组合')
})

/* ── 规则 7：荷载样式引用必须存在 ────────────────────────────────── */

test('R7 正例：引用存在的样式名；反例：引用不存在的样式名被检出', () => {
  assertOk(
    validateProjectDocument(
      baseDocument([
        { name: '工况', type: 'linear-static', loads: [{ pattern: '活载', factor: 1 }], spec: { type: 'linear-static' } },
      ]),
      REGISTRIES,
    ),
    '合法样式引用',
  )
  const report = validateProjectDocument(
    baseDocument([
      {
        name: '工况',
        type: 'linear-static',
        loads: [{ pattern: '不存在的样式', factor: 1 }],
        spec: { type: 'linear-static' },
      },
    ]),
    REGISTRIES,
  )
  assertHasError(report, 'case-pattern-missing', '悬空样式引用')
})

/* ── 旧版本被显式拒绝（v3 及更早为破坏性变更） ───────────────────── */

test('旧版本文档：v3 被显式拒绝，错误文案说明迁移入口与重建要求', () => {
  const v3 = {
    ...baseDocument([linearCase('恒载工况')]),
    formatVersion: 3,
  } as unknown as ProjectDocument
  const report = validateProjectDocument(v3, REGISTRIES)
  assertHasError(report, 'format-version-unsupported', 'v3 文档')
  const message = report.issues.find((issue) => issue.code === 'format-version-unsupported')?.message ?? ''
  assert.match(message, /已不再支持打开/)
  assert.match(message, /v6/)
})

/* ── 分析级：续算链 / 阶段拆除尚未实现（ADR §5） ─────────────────── */

test('分析级：静力续算链放行（P4 已落地）；时程续算仍显式 NOT_IMPLEMENTED', () => {
  // 静力增量续算（线性 / 非线性 standard）由 P4 接通：文档级合法 → 分析级也放行，
  // 否则"保存得了、也算得了"的文档会被校验器拦在运行前。
  const staticChain = baseDocument([nonlinearCase('A'), nonlinearCase('B', 'A')])
  assertOk(validateProjectDocument(staticChain, REGISTRIES), '保存级')
  assertOk(validateForAnalysis(staticChain, REGISTRIES), '分析级放行静力续算链')

  // 直接积分非线性时程：文档级合法（ADR-0024 §3 允许），但内核还没有瞬态状态传递。
  const timeHistoryChain = baseDocument([
    nonlinearCase('A'),
    timeHistoryCase('B', { linearity: 'nonlinear', continuesFrom: 'A' }),
  ])
  assertOk(validateProjectDocument(timeHistoryChain, REGISTRIES), '保存级允许时程续算')
  assertHasError(
    validateForAnalysis(timeHistoryChain, REGISTRIES),
    'case-continuation-not-implemented',
    '分析级拒绝时程续算',
  )
})

test('分析级：施工阶段 deactivates 显式 NOT_IMPLEMENTED（内核无单元移除）', () => {
  const document = baseDocument([
    {
      name: '施工',
      type: 'staged-construction',
      spec: {
        type: 'staged-construction',
        stages: [
          { name: 's1', activates: [1] },
          { name: 's2', deactivates: [1] },
        ],
      },
    },
  ])
  assertOk(validateProjectDocument(document, REGISTRIES), '保存级允许阶段拆除字段')
  assertHasError(
    validateForAnalysis(document, REGISTRIES),
    'case-stage-deactivation-not-implemented',
    '分析级拒绝阶段拆除',
  )
})
