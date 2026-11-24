/**
 * 英文渲染冒烟：面板内容必须跟着当前 locale 走。
 *
 * 断言方式：**不硬编码英文原文**，而是与 `translate('en-US', key)` 比。
 * 这样改机翻措辞不会误红；真正要钉住的是"这块文案确实来自 catalog 的英文"，
 * 而不是回退成了中文（translate 缺词条时会回退，界面上看不出来）。
 *
 * 同时钉住**单位 / 分量符号不翻译**：β、L / m、mm 这些不是单词。
 */
import assert from 'node:assert/strict'
import { test } from 'node:test'

import { buildCaseTree, statusBadge } from '../case-tree.js'
import { setLocale, translate } from '../i18n.js'
import { buildLoads } from '../loads.js'
import { buildModelTree } from '../model-tree.js'
import { buildProperties } from '../properties.js'
import { buildResults } from '../results.js'
import { buildMemberTable } from '../tables.js'
import { axisTitleOf, buildTimeHistoryView, locateDof } from '../time-history-view.js'
import { sampleDocument, sampleRun } from './fixtures.js'

const en = (key, params) => translate('en-US', key, params)

/** 在英文下跑一段断言，结束后恢复中文（不污染同进程的其它用例）。 */
function inEnglish(run) {
  setLocale('en-US')
  try {
    run()
  } finally {
    setLocale('zh-CN')
  }
}

test('英文渲染：模型树的分组名 / 摘要 / 空态', () => {
  inEnglish(() => {
    const document = sampleDocument()
    const tree = buildModelTree({ document })
    assert.deepEqual(
      tree.groups.map((group) => group.label),
      [
        en('workbench.tree.nodes'),
        en('workbench.tree.members'),
        en('workbench.tree.slabs'),
        en('workbench.tree.supports'),
        en('workbench.tree.constraints'),
        en('workbench.tree.prestress'),
        en('workbench.tree.loads'),
        en('workbench.tree.stages'),
      ],
    )
    assert.ok(
      tree.summary.includes(en('workbench.tree.summary-members', { count: document.members.length })),
      `摘要应是英文：${tree.summary}`,
    )
    assert.equal(buildModelTree({ document: null }).message, en('workbench.tree.no-document'))
    const emptyMembers = buildModelTree({ document: { ...document, members: [] } })
    assert.equal(
      emptyMembers.groups.find((group) => group.key === 'members').empty,
      en('workbench.tree.empty-members'),
    )
  })
})

test('英文渲染：属性面板的字段名与标题', () => {
  inEnglish(() => {
    const document = sampleDocument()
    const properties = buildProperties({
      document,
      selection: { kind: 'member', id: 1 },
    })
    const labels = properties.rows.map((row) => row.label)
    for (const key of [
      'workbench.section',
      'workbench.material',
      'workbench.offset',
      'workbench.behavior',
      'workbench.elastic-modulus',
      'workbench.density',
    ]) {
      assert.ok(labels.includes(en(key)), `字段名应是英文 ${key}：${labels.join(' / ')}`)
    }
    assert.ok(properties.title.startsWith(en('workbench.member-title', { id: 1 })))
  })
})

test('英文渲染：荷载面板段标题与空态', () => {
  inEnglish(() => {
    const document = sampleDocument()
    const loads = buildLoads({ document })
    assert.equal(
      loads.summary,
      en('workbench.loads.summary', {
        patterns: document.patterns.length,
        cases: document.loadCases.length,
        combinations: document.loadCombinations.length,
      }),
    )
    const empty = buildLoads({ document: null })
    assert.equal(empty.message, en('workbench.loads.no-document'))
  })
})

test('英文渲染：表格表头（单位与分量符号不翻译）', () => {
  inEnglish(() => {
    const table = buildMemberTable({ document: sampleDocument() })
    const labels = table.columns.map((column) => column.label)
    assert.deepEqual(labels, [
      en('workbench.id'),
      en('workbench.type'),
      en('workbench.section'),
      en('workbench.material'),
      'β',
      'L / m',
      en('workbench.status'),
    ])
  })
})

test('英文渲染：工况树状态徽标与摘要', () => {
  inEnglish(() => {
    const document = sampleDocument()
    const tree = buildCaseTree({ document })
    assert.equal(statusBadge('finished').label, en('workbench.case-tree.status.finished'))
    assert.equal(statusBadge('not-run').label, en('workbench.case-tree.status.not-run'))
    assert.equal(
      tree.summary,
      en('workbench.case-tree.summary', {
        cases: tree.counts.total,
        combinations: document.loadCombinations.length,
        finished: tree.counts.finished,
        notRun: tree.counts['not-run'],
        couldNotStart: tree.counts['could-not-start'],
        notFinished: tree.counts['not-finished'],
      }),
    )
    assert.equal(buildCaseTree({ document: null }).message, en('workbench.case-tree.no-document'))
  })
})

test('英文渲染：结果面板的未求解 / 过期空态', () => {
  inEnglish(() => {
    const unsolved = buildResults({})
    assert.equal(unsolved.state, 'unsolved')
    assert.equal(unsolved.message, en('workbench.not-solved'))
    assert.equal(unsolved.detail, en('workbench.results.unsolved-detail'))
    const expired = buildResults({ stale: true })
    assert.equal(expired.state, 'expired')
    assert.equal(expired.message, en('workbench.results-expired'))
    // 有结果时元信息是英文，求解器 id / 哈希原样保留。
    const ready = buildResults({ run: sampleRun() })
    assert.equal(ready.state, 'ready')
    assert.ok(en('workbench.results.dofs-meta', { dofs: 6 }).includes('6'))
  })
})

test('英文渲染：时程视图的结点位置与纵轴（mm / rad 不翻译）', () => {
  inEnglish(() => {
    assert.equal(locateDof(1, 6).location, en('workbench.th.location', { node: 1, name: 'uY' }))
    assert.equal(axisTitleOf(0), en('workbench.th.axis-displacement'))
    assert.ok(axisTitleOf(0).includes('mm'))
    assert.equal(axisTitleOf(3), en('workbench.th.axis-rotation'))
    assert.ok(axisTitleOf(3).includes('rad'))
    const view = buildTimeHistoryView(
      { caseName: '时程 1', dt: 0.01, steps: 3, peak: { displacements: [1, 2, 3, 4, 5] } },
      6,
    )
    assert.equal(view.rows[0].location, en('workbench.th.location', { node: 1, name: 'uX' }))
  })
})

test('英文错误外壳翻译，内核诊断码 / 服务端原文原样保留', () => {
  inEnglish(() => {
    // 外壳（"求解失败："）翻译，服务端 message 逐字保留——包括诊断码。
    assert.equal(
      en('workbench.analysis.solve-failed', { message: '[MATRIX_SINGULAR] singular matrix' }),
      'Solve failed: [MATRIX_SINGULAR] singular matrix',
    )
    assert.equal(
      en('workbench.results.solve-failed', { error: '[MATRIX_SINGULAR] singular matrix' }),
      'Solve failed (server text): [MATRIX_SINGULAR] singular matrix',
    )
    // 内核诊断码不是词条：任何语言下都不会被"翻译"成别的字符串。
    assert.ok(!JSON.stringify(translate('en-US', 'workbench.results.solve-failed')).includes('矩阵'))
  })
})
