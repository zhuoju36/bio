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

import { buildCaseTree, caseTreePanel, statusBadge } from '../case-tree.js'
import { setLocale, t, translate } from '../i18n.js'
import { buildModelTree, modelTreePanel } from '../model-tree.js'
import { buildProperties, propertiesPanel } from '../properties.js'
import { resultsPanel } from '../results.js'
import { buildSelectedResult } from '../selected-result.js'
import { buildResultTable, tablesPanel } from '../tables.js'
import { axisTitleOf, buildTimeHistoryView, locateDof } from '../time-history-view.js'
import {
  sampleDocument,
  sampleMemberToElements,
  sampleRunWithEndForces,
} from './fixtures.js'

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

test('英文渲染：面板标题（左栏/右栏/底栏的标签与段下拉）随语言变化', () => {
  const panels = [
    [modelTreePanel, 'workbench.tree.panel'],
    [propertiesPanel, 'workbench.properties.panel'],
    [resultsPanel, 'workbench.results'],
    [caseTreePanel, 'workbench.case-tree.title'],
    [tablesPanel, 'workbench.table'],
  ]
  for (const [panel, key] of panels) {
    assert.equal(panel.title, translate('zh-CN', key), `${panel.id} 中文标题来自词条`)
  }
  inEnglish(() => {
    for (const [panel, key] of panels) {
      assert.equal(panel.title, en(key), `${panel.id} 英文标题来自词条（不是回退中文）`)
    }
  })
  // 切回中文后仍是同一个 getter 现算，不需要重注册面板。
  for (const [panel, key] of panels) {
    assert.equal(panel.title, translate('zh-CN', key))
  }
})

test('英文渲染：模型树的分组名 / 空态', () => {
  inEnglish(() => {
    const document = sampleDocument()
    const tree = buildModelTree({ document })
    assert.deepEqual(
      tree.groups.map((group) => group.label),
      [
        en('workbench.tree.materials'),
        en('workbench.tree.frame-sections'),
        en('workbench.tree.surface-sections'),
        en('workbench.tree.solid-sections'),
        en('workbench.tree.cable-sections'),
        en('workbench.tree.groups'),
        en('workbench.tree.time-functions'),
        en('workbench.tree.mass-sources'),
        en('workbench.tree.nodes'),
        en('workbench.tree.members'),
        en('workbench.tree.slabs'),
        en('workbench.tree.solids'),
        en('workbench.tree.cables'),
        en('workbench.tree.supports'),
        en('workbench.tree.constraints'),
        en('workbench.rigid-link.tree-group'),
        en('workbench.tree.prestress'),
        en('workbench.tree.loads'),
        en('workbench.tree.stages'),
      ],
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
      'workbench.elastic-modulus',
      'workbench.density',
    ]) {
      assert.ok(labels.includes(en(key)), `字段名应是英文 ${key}：${labels.join(' / ')}`)
    }
    assert.ok(properties.title.startsWith(en('workbench.member-title', { id: 1 })))
  })
})

test('英文渲染：结果表概览表头（单位 / 结点编号不翻译）', () => {
  inEnglish(() => {
    const table = buildResultTable({ document: sampleDocument(), run: sampleRunWithEndForces() })
    assert.deepEqual(
      table.columns.map((column) => column.label),
      [
        en('workbench.case'),
        en('workbench.max-displacement'),
        en('workbench.location'),
        en('workbench.max-bending-moment'),
        en('workbench.location'),
        en('workbench.support-reactions'),
      ],
    )
    assert.match(table.rows[0].cells[1].text, /m$/, '位移单位 m 不翻译')
    assert.match(table.rows[0].cells[3].text, /kN·m$/, '弯矩单位 kN·m 不翻译')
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
        finished: tree.counts.finished,
        notRun: tree.counts['not-run'],
        couldNotStart: tree.counts['could-not-start'],
        notFinished: tree.counts['not-finished'],
      }),
    )
    assert.equal(buildCaseTree({ document: null }).message, en('workbench.case-tree.no-document'))
  })
})

test('英文渲染：结果面板的选择提示 / 未求解 / 过期 / 构件端力', () => {
  inEnglish(() => {
    const none = buildSelectedResult({ selectionSet: { members: [], nodes: [] } })
    assert.equal(none.state, 'no-selection')
    assert.equal(none.message, en('workbench.selected-results.no-selection'))
    const multiple = buildSelectedResult({ selectionSet: { members: [1, 2], nodes: [] } })
    assert.equal(
      multiple.message,
      en('workbench.selected-results.multi-selection', { count: '2' }),
    )

    const selected = { selectionSet: { members: [1], nodes: [] } }
    const unsolved = buildSelectedResult(selected)
    assert.equal(unsolved.state, 'unsolved')
    assert.equal(unsolved.message, en('workbench.not-solved'))
    assert.equal(unsolved.detail, en('workbench.results.unsolved-detail'))
    const expired = buildSelectedResult({ ...selected, stale: true })
    assert.equal(expired.state, 'expired')
    assert.equal(expired.message, en('workbench.results-expired'))

    const ready = buildSelectedResult({
      ...selected,
      document: sampleDocument(),
      run: sampleRunWithEndForces(),
      memberToElements: sampleMemberToElements(),
      resultCase: '恒载',
    })
    assert.equal(ready.state, 'ready')
    assert.equal(
      ready.target.label,
      en('workbench.selected-results.member.title-named', { id: 1, name: 'C1' }),
    )
    assert.equal(ready.rows[0].components[0].label, en('workbench.component.axial'))
    assert.equal(
      ready.notes[0],
      en('workbench.selected-results.axial-sign'),
    )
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
