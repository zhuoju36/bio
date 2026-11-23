import assert from 'node:assert/strict'
import { test } from 'node:test'

import type {
  DocumentLoadCase,
  DocumentLoadCombination,
  LoadPattern,
  ProjectDocument,
} from './document.ts'
import { projectDocumentToLegacy } from './legacy-projection.ts'

/**
 * 派生层临时投影（**P2 删除**）的契约测试。
 *
 * 投影是 P1 的桥：v4 文档 → v3 派生/求解视图。它必须是**保守**的——
 * 表达不了的 v4 语义（多分析主体共存、FNA 续算、谱函数引用、阶段拆除）
 * 一律显式失败，而不是丢掉后算出一个"看起来正常"的结果。
 */

const PATTERNS: readonly LoadPattern[] = [
  {
    id: 10,
    name: '恒载',
    kind: 'dead',
    selfWeightMultiplier: 1,
    loads: [{ kind: 'line', member: 1, direction: 'local-z', q: -30_000 }],
  },
  {
    id: 11,
    name: '风载',
    kind: 'wind',
    loads: [{ kind: 'line', member: 1, direction: 'local-x', q: 8_000 }],
  },
]

function linearCase(name: string, pattern: string, factor = 1): DocumentLoadCase {
  return {
    name,
    type: 'linear-static',
    loads: [{ pattern, factor }],
    spec: { type: 'linear-static' },
  }
}

function documentWith(
  loadCases: readonly DocumentLoadCase[],
  loadCombinations: readonly DocumentLoadCombination[] = [],
): Parameters<typeof projectDocumentToLegacy>[0] {
  return {
    patterns: PATTERNS,
    loadCases,
    loadCombinations,
    analysisConfig: {
      discretization: { segmentsPerMember: 1 },
      assumptions: { rigidDiaphragm: false, planeSection: true, slabInplaneStiffness: false },
    },
  }
}

test('投影：单一 linear-static 与 v3 等价——工况发合成 id、样式名换回 patternId', () => {
  const project = projectDocumentToLegacy(
    documentWith(
      [linearCase('恒载工况', '恒载'), linearCase('风载工况', '风载', 1.4)],
      [{ name: '基本组合', kind: 'linear-add', factors: { 恒载工况: 1.2, 风载工况: 1.4 } }],
    ),
  )

  assert.deepEqual(project.loadCases, [
    { id: 1, name: '恒载工况', patterns: [{ patternId: 10, factor: 1 }] },
    { id: 2, name: '风载工况', patterns: [{ patternId: 11, factor: 1.4 }] },
  ])
  assert.deepEqual(project.loadCombinations, [
    {
      id: 1,
      name: '基本组合',
      kind: 'fundamental',
      factors: [
        { caseId: 1, factor: 1.2 },
        { caseId: 2, factor: 1.4 },
      ],
    },
  ])
  assert.equal(project.analysisConfig.type, 'linear')
  assert.equal(project.documentStages, undefined)
})

test('投影：模态工况决定 analysisType，线性静力工况仍然进荷载工况表（老夹具口径）', () => {
  const modal: DocumentLoadCase = {
    name: '模态',
    type: 'modal',
    spec: { type: 'modal', numModes: 7, massSource: 'dead+live', method: 'eigen' },
  }
  const project = projectDocumentToLegacy(
    documentWith([linearCase('恒载工况', '恒载'), modal]),
  )
  assert.equal(project.analysisConfig.type, 'modal')
  assert.deepEqual(project.analysisConfig.modal, { numModes: 7 })
  assert.equal(project.analysisConfig.massSource, 'dead+live')
  assert.deepEqual(
    project.loadCases.map((loadCase) => loadCase.name),
    ['恒载工况'],
    '模态工况是分析参数、不是荷载工况，不进 v3 的 loadCases',
  )
})

test('投影：两个互不相干的分析主体（modal + nonlinear）显式 NOT_IMPLEMENTED', () => {
  assert.throws(
    () =>
      projectDocumentToLegacy(
        documentWith([
          { name: '模态', type: 'modal', spec: { type: 'modal', numModes: 3, massSource: 'dead', method: 'eigen' } },
          {
            name: '推覆',
            type: 'nonlinear-static',
            loads: [{ pattern: '恒载', factor: 1 }],
            spec: {
              type: 'nonlinear-static',
              numSteps: 10,
              tolerance: 1e-6,
              maxIterations: 20,
              loadApplication: 'full',
            },
          },
        ]),
      ),
    /case-projection-not-implemented[\s\S]*多种分析主体/,
  )
})

test('投影：施工阶段工况还原成 v3 的 documentStages，id 从现有最大 id + 1 起算', () => {
  const staged: DocumentLoadCase = {
    name: '两段施工',
    type: 'staged-construction',
    spec: {
      type: 'staged-construction',
      stages: [
        { name: '第 1 段', activates: [1], loads: [{ pattern: '恒载', factor: 1 }] },
        { name: '第 2 段', loads: [{ pattern: '风载', factor: 1 }] },
      ],
    },
  }
  const project = projectDocumentToLegacy(documentWith([staged]))
  assert.deepEqual(project.documentStages, [
    { id: 12, name: '第 1 段', activates: [1], loads: [{ patternId: 10, factor: 1 }] },
    { id: 13, name: '第 2 段', activates: [], loads: [{ patternId: 11, factor: 1 }] },
  ])
  assert.equal(project.analysisConfig.type, 'linear')
})

test('投影：阶段 deactivates 显式 NOT_IMPLEMENTED（v3 的阶段没有拆除语义）', () => {
  const staged: DocumentLoadCase = {
    name: '拆撑',
    type: 'staged-construction',
    spec: {
      type: 'staged-construction',
      stages: [
        { name: '建', activates: [1] },
        { name: '拆', deactivates: [1] },
      ],
    },
  }
  assert.throws(
    () => projectDocumentToLegacy(documentWith([staged])),
    /case-projection-not-implemented[\s\S]*deactivates/,
  )
})

test('投影：NOT_IMPLEMENTED 工况类型显式失败（不静默降级成静力）', () => {
  const moving: DocumentLoadCase = {
    name: '移动荷载',
    type: 'moving-load',
    spec: { type: 'moving-load' },
  }
  assert.throws(
    () => projectDocumentToLegacy(documentWith([moving])),
    /case-projection-not-implemented[\s\S]*尚未实现/,
  )
})

test('投影：反应谱内联谱转成 v3 的 directions；具名谱函数引用显式 NOT_IMPLEMENTED', () => {
  const modal: DocumentLoadCase = {
    name: '模态',
    type: 'modal',
    spec: { type: 'modal', numModes: 10, massSource: 'dead', method: 'eigen' },
  }
  const inline: DocumentLoadCase = {
    name: '反应谱',
    type: 'response-spectrum',
    spec: {
      type: 'response-spectrum',
      modalCase: '模态',
      combination: 'srss',
      damping: 0.05,
      spectrum: {
        kind: 'inline',
        valueKind: 'displacement',
        points: [
          { period: 0.1, value: 0.001 },
          { period: 1, value: 0.0001 },
        ],
      },
    },
  }
  const project = projectDocumentToLegacy(documentWith([linearCase('恒载工况', '恒载'), modal, inline]))
  assert.equal(project.analysisConfig.type, 'response-spectrum')
  const options = project.analysisConfig.responseSpectrum
  assert.ok(options !== undefined)
  assert.equal(options.method, 'SRSS')
  assert.equal(options.dampingRatio, 0.05)
  assert.equal(options.directions?.length, 1)
  assert.equal(options.directions?.[0]?.dir, 0)
  assert.equal(options.directions?.[0]?.spectrum.kind, 'displacement')

  const reference: DocumentLoadCase = {
    name: '反应谱',
    type: 'response-spectrum',
    spec: {
      type: 'response-spectrum',
      modalCase: '模态',
      combination: 'cqc',
      damping: 0.05,
      spectrum: { kind: 'reference', name: 'GB50011-2010' },
    },
  }
  assert.throws(
    () => projectDocumentToLegacy(documentWith([linearCase('恒载工况', '恒载'), modal, reference])),
    /case-projection-not-implemented[\s\S]*谱函数/,
  )
})

test('投影：样式名重复 / 悬空引用都显式失败（按名引用不能猜）', () => {
  const duplicated = {
    ...documentWith([linearCase('工况', '恒载')]),
    patterns: [...PATTERNS, { ...PATTERNS[0]!, id: 12 }],
  } as Parameters<typeof projectDocumentToLegacy>[0]
  assert.throws(
    () => projectDocumentToLegacy(duplicated),
    /case-projection-not-implemented[\s\S]*重复/,
  )

  assert.throws(
    () => projectDocumentToLegacy(documentWith([linearCase('工况', '不存在的样式')])),
    /case-projection-not-implemented[\s\S]*不存在的荷载样式/,
  )
})

test('投影：时程工况的 spec.loads 转写为 v3 的 timeSeries，dt/steps/rayleigh 进入分析设置', () => {
  const timeHistory: DocumentLoadCase = {
    name: '时程',
    type: 'time-history',
    spec: {
      type: 'time-history',
      linearity: 'nonlinear',
      method: 'direct',
      dt: 0.02,
      steps: 500,
      rayleigh: [0.1, 0.2],
      loads: [{ node: 1, dof: 0, kind: 'const', a: 5000 }],
    },
  }
  const project = projectDocumentToLegacy(documentWith([timeHistory]))
  assert.equal(project.analysisConfig.type, 'time-history')
  assert.deepEqual(project.analysisConfig.timeHistory, {
    dt: 0.02,
    steps: 500,
    rayleighMass: 0.1,
    rayleighStiffness: 0.2,
  })
  assert.deepEqual(project.loadCases[0]?.timeSeries, [
    { node: 1, dof: 0, kind: 'const', a: 5000 },
  ])
})

test('投影：缺少 analysisConfig 的最小模型按缺省（1 段 / 无特殊假定）投影', () => {
  const project = projectDocumentToLegacy({
    patterns: PATTERNS,
    loadCases: [linearCase('恒载工况', '恒载')],
    loadCombinations: [],
  } as unknown as ProjectDocument as Parameters<typeof projectDocumentToLegacy>[0])
  assert.deepEqual(project.analysisConfig.discretization, { segmentsPerMember: 1 })
  assert.deepEqual(project.analysisConfig.assumptions, {
    rigidDiaphragm: false,
    planeSection: true,
    slabInplaneStiffness: false,
  })
})
