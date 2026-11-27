/**
 * 工况对话框的**结构化阶段草稿**接线测试（P7.3）。
 *
 * 纯模型在 `stage-editor.test.js` 里钉；这里只钉接线决策点：
 *  - 结构化模式：`caseDraftErrors` 的问题**定位到阶段与字段**（不是一条
 *    "阶段 JSON 有错"的笼统提示），`buildCaseDefinition` 写出规范化阶段；
 *  - JSON 模式：仍走 `parseStages`，保存的是用户原文；
 *  - 两种模式互不污染：结构化草稿的修改不会被 JSON 模式的旧文本覆盖。
 */
import assert from 'node:assert/strict'
import { test } from 'node:test'

import { blankCaseDraft, buildCaseDefinition, caseDraftErrors, draftFromCase } from '../case-dialog.js'
import { setLocale } from '../i18n.js'
import { newStageRow } from '../stage-editor.js'

setLocale('zh-CN')

function document() {
  return {
    members: [
      { id: 1, kind: 'frame', groupIds: [12] },
      { id: 2, kind: 'frame', groupIds: [12] },
      { id: 3, kind: 'frame', groupIds: [] },
    ],
    groups: [{ id: 12, kind: 'group', name: '首段组', membership: 'explicit', attributes: {} }],
    patterns: [{ name: '恒载样式', kind: 'dead' }],
    loadCases: [],
  }
}

function stagedDraft(rows) {
  const draft = blankCaseDraft({ name: '施工', type: 'staged-construction' })
  draft.params.stagesRows = rows
  draft.params.stagesMode = 'structured'
  return draft
}

test('结构化阶段：合法三阶段零错误，buildCaseDefinition 写出规范化阶段', () => {
  const rows = [
    { ...newStageRow(0), name: '第 1 段', activates: [3] },
    { ...newStageRow(1), name: '第 2 段', activateGroups: [12] },
    {
      ...newStageRow(2),
      name: '第 3 段',
      loads: [{ pattern: '恒载样式', factor: '1' }],
    },
  ]
  const draft = stagedDraft(rows)
  const errors = caseDraftErrors(draft, document(), {})
  assert.deepEqual(errors, [])
  const definition = buildCaseDefinition(draft, document())
  assert.equal(definition.type, 'staged-construction')
  assert.deepEqual(definition.spec.stages, [
    { name: '第 1 段', activates: [3] },
    { name: '第 2 段', activateGroups: [12] },
    { name: '第 3 段', loads: [{ pattern: '恒载样式', factor: 1 }] },
  ])
})

test('结构化阶段：错误定位到具体阶段与字段（未知组 / 重复激活）', () => {
  const rows = [
    { ...newStageRow(0), name: '第 1 段', activates: [1] },
    { ...newStageRow(1), name: '第 2 段', activates: [1], activateGroups: [99] },
  ]
  const errors = caseDraftErrors(stagedDraft(rows), document(), {})
  const fields = errors.map((error) => error.field)
  assert.ok(fields.includes('spec.stages.1.activates'), fields.join(','))
  assert.ok(fields.includes('spec.stages.1.activateGroups'), fields.join(','))
  assert.ok(
    errors.some((error) => error.field === 'spec.stages.1.activateGroups' && error.message.includes('99')),
    JSON.stringify(errors),
  )
  assert.throws(() => buildCaseDefinition(stagedDraft(rows), document()), /第 2 个阶段/)
})

test('JSON 模式：仍走 parseStages（原文保存），不与结构化行互相覆盖', () => {
  const draft = stagedDraft([
    { ...newStageRow(0), name: '结构里的名字', activates: [1] },
  ])
  draft.params.stagesMode = 'json'
  draft.params.stagesText = JSON.stringify([
    { name: 'JSON 里的名字', activateGroups: [12] },
  ])
  const errors = caseDraftErrors(draft, document(), {})
  assert.deepEqual(errors, [])
  const definition = buildCaseDefinition(draft, document())
  assert.deepEqual(definition.spec.stages, [{ name: 'JSON 里的名字', activateGroups: [12] }])

  // 非法 JSON 只报 JSON 错误，结构化行原样保留（切回结构时不会被污染）。
  draft.params.stagesText = '[{'
  const invalid = caseDraftErrors(draft, document(), {})
  assert.ok(invalid.some((error) => error.field === 'spec.stagesText'))
  assert.equal(draft.params.stagesRows[0].name, '结构里的名字')
})

test('draftFromCase：既有工况的阶段行从文档阶段派生（含编组与荷载）', () => {
  const draft = draftFromCase({
    name: '既有施工',
    type: 'staged-construction',
    spec: {
      type: 'staged-construction',
      stages: [
        { name: '第 1 段', activateGroups: [12], loads: [{ pattern: '恒载样式', factor: 1.5 }] },
        { name: '第 2 段', activates: [3] },
      ],
    },
  })
  assert.equal(draft.params.stagesMode, 'structured', '默认打开结构化编辑器')
  assert.equal(draft.params.stagesRows.length, 2)
  assert.deepEqual(draft.params.stagesRows[0].activateGroups, [12])
  assert.deepEqual(draft.params.stagesRows[0].loads, [{ pattern: '恒载样式', factor: '1.5' }])
  assert.deepEqual(draft.params.stagesRows[1].activates, [3])

  // 没有任何阶段的 staged 工况（坏文档）：给一行空阶段，用户能看到"至少要一阶段"。
  const empty = draftFromCase({
    name: '空阶段',
    type: 'staged-construction',
    spec: { type: 'staged-construction', stages: [] },
  })
  assert.equal(empty.params.stagesRows.length, 1)
})
