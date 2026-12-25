import assert from 'node:assert/strict'
import { test } from 'node:test'

import { combinationFrameSpanLoad, createSpanLoadIndex } from './element-span-loads.ts'
import type { ProjectDocumentV8 } from './document.ts'
import type { AnalysisModel } from './model.ts'

function combinationDocument(kind: string, factors: Readonly<Record<string, number>>) {
  return {
    loadCombinations: [{ name: 'C', kind, factors }],
  } as unknown as Pick<ProjectDocumentV8, 'loadCombinations'>
}

function modelWithCases(cases: readonly unknown[]): Pick<AnalysisModel, 'cases'> {
  return { cases } as unknown as Pick<AnalysisModel, 'cases'>
}

function staticCase(name: string, elementLoads: readonly unknown[]) {
  return { name, type: 'linear-static', spec: { type: 'linear-static' }, elementLoads }
}

test('linear-add：按组合系数叠加 ElementLoad，缺省 ramp 等于 components（均布）', () => {
  const document = combinationDocument('linear-add', { D: 1.2, L: 1.4 })
  const model = modelWithCases([
    staticCase('D', [{ element: 1, components: [0, -1000, 0, 0, 0, 0] }]),
    staticCase('L', [{ element: 1, components: [0, -2000, 0, 0, 0, 0] }]),
  ])
  const result = combinationFrameSpanLoad(document, model, 1, 'C')
  assert.equal(result.failure, undefined)
  assert.ok(Math.abs(result.load.qv1 + (1.2 * 1000 + 1.4 * 2000)) < 1e-12)
  assert.ok(Math.abs(result.load.qv2 + (1.2 * 1000 + 1.4 * 2000)) < 1e-12)
  assert.equal(result.load.explicit, true)
})

test('ramp 两端集度、多条荷载与轴向分量按分量叠加；别的单元不串入', () => {
  const document = combinationDocument('linear-add', { D: 1 })
  const model = modelWithCases([
    staticCase('D', [
      { element: 1, components: [100, -1000, 300, 0, 0, 0], ramp: [50, -3000, 150, 0, 0, 0] },
      { element: 1, components: [10, -500, -100, 0, 0, 0] },
      { element: 2, components: [999, 999, 999, 0, 0, 0] },
    ]),
  ])
  const result = combinationFrameSpanLoad(document, model, 1, 'C')
  assert.equal(result.failure, undefined)
  assert.deepEqual(
    [result.load.qu1, result.load.qu2, result.load.qv1, result.load.qv2, result.load.qw1, result.load.qw2],
    [110, 60, -1500, -3500, 200, 50],
  )
})

test('含反应谱的 linear-add：RSA 工况不贡献静力 ElementLoad（只取静力 S）', () => {
  const document = combinationDocument('linear-add', { D: 1, RSA1: 1 })
  const model = modelWithCases([
    staticCase('D', [{ element: 1, components: [0, -1000, 0, 0, 0, 0] }]),
    {
      name: 'RSA1',
      type: 'response-spectrum',
      spec: { type: 'response-spectrum' },
      elementLoads: [{ element: 1, components: [0, -99999, 0, 0, 0, 0] }],
    },
  ])
  const result = combinationFrameSpanLoad(document, model, 1, 'C')
  assert.equal(result.failure, undefined)
  assert.ok(Math.abs(result.load.qv1 + 1000) < 1e-12)
})

test('工况缺失 / 连续加载链 / 非静力工况 / 分布力矩 → 显式 failure，不返回假荷载', () => {
  const document = combinationDocument('linear-add', { D: 1 })
  const missing = combinationFrameSpanLoad(document, modelWithCases([]), 1, 'C')
  assert.ok(missing.failure !== undefined)
  assert.match(missing.failure, /不在派生模型|工况表/)
  assert.equal(missing.load.explicit, false)

  const chain = modelWithCases([
    {
      name: 'D',
      type: 'linear-static',
      spec: { type: 'linear-static' },
      continuesFrom: 'D0',
      elementLoads: [{ element: 1, components: [0, -1000, 0, 0, 0, 0] }],
    },
  ])
  const chained = combinationFrameSpanLoad(document, chain, 1, 'C')
  assert.ok(chained.failure !== undefined)
  assert.match(chained.failure, /continuesFrom|连续加载链/)

  const modal = modelWithCases([
    { name: 'D', type: 'modal', spec: { type: 'modal' }, elementLoads: [] },
  ])
  const nonStatic = combinationFrameSpanLoad(document, modal, 1, 'C')
  assert.ok(nonStatic.failure !== undefined)
  assert.match(nonStatic.failure, /modal/)

  const moment = modelWithCases([
    staticCase('D', [{ element: 1, components: [0, 0, 0, 100, 0, 0] }]),
  ])
  const distributedMoment = combinationFrameSpanLoad(document, moment, 1, 'C')
  assert.ok(distributedMoment.failure !== undefined)
  assert.match(distributedMoment.failure, /分布力矩/)
})

test('envelope / absolute-add / srss 显式拒绝；组合缺失保留 warning + 空荷载', () => {
  for (const kind of ['envelope', 'absolute-add', 'srss']) {
    const result = combinationFrameSpanLoad(
      combinationDocument(kind, { D: 1 }),
      modelWithCases([staticCase('D', [{ element: 1, components: [0, -1000, 0, 0, 0, 0] }])]),
      1,
      'C',
    )
    assert.ok(result.failure !== undefined, `${kind} 必须显式拒绝`)
    assert.match(result.failure, new RegExp(kind))
    assert.equal(result.load.explicit, false)
  }
  const absent = combinationFrameSpanLoad(
    combinationDocument('linear-add', { D: 1 }),
    modelWithCases([]),
    1,
    '不存在',
  )
  assert.equal(absent.failure, undefined)
  assert.equal(absent.load.explicit, false)
  assert.match(absent.warnings.join('；'), /不在文档 loadCombinations/)
})

test('ADR-0079 A-21：createSpanLoadIndex 查询结果与全扫逐位一致且覆盖大表性能', () => {
  const loads = Array.from({ length: 2000 }, (_, i) => ({
    element: i + 1,
    components: [100, -1000 - i, -2000, 0, 0, 0] as readonly number[],
    ramp: [200, -1500 - i, -2500, 0, 0, 0] as readonly number[],
  }))
  const doc = combinationDocument('linear-add', { D: 1.3 })
  const model = modelWithCases([staticCase('D', loads)])
  const index = createSpanLoadIndex(doc, model)
  for (const id of [1, 500, 1999, 2000, 9999]) {
    const direct = combinationFrameSpanLoad(doc, model, id, 'C')
    const indexed = combinationFrameSpanLoad(doc, model, id, 'C', index)
    assert.deepEqual(indexed, direct)
  }
})
