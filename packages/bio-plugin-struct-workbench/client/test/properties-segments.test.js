/**
 * 属性面板「细分段数」的**只读回显** + 数据层（P7.3.2）。
 *
 * 编辑入口已迁到「指定 → 框架 → 细分…」：面板只显示当前段数（单根 / 多选
 * 公共值 / "多个值"），不得有输入框或保存按钮。这里同时钉住解析器边界与
 * 服务端锁定闸门（`submitMemberSegments` 仍被「指定」对话框复用）。
 */
import assert from 'node:assert/strict'
import { test } from 'node:test'

import { t } from '../i18n.js'
import {
  MEMBER_SEGMENTS_MAX,
  MEMBER_SEGMENTS_MIN,
  buildMemberSegmentsEdit,
  buildProperties,
  parseSegmentsInput,
  renderProperties,
  submitMemberSegments,
} from '../properties.js'
import { collectElements, createStubDocument } from './dom-stub.js'
import { renderDom } from '../vdom.js'
import { sampleDocument } from './fixtures.js'

/** 在文档里给某根构件加 segments（不动其它字段）。 */
function documentWithSegments(memberId, segments) {
  const document = sampleDocument()
  document.members = document.members.map((member) =>
    member.id === memberId ? { ...member, segments } : member,
  )
  return document
}

/** 面板里会写文档的控件。 */
function editControls(root) {
  return collectElements(root, (element) => {
    if (element.tagName === 'INPUT' || element.tagName === 'SELECT' || element.tagName === 'TEXTAREA') {
      return true
    }
    const action = element.dataset?.action
    return typeof action === 'string' && /^save-|^apply-/.test(action)
  })
}

function segmentsRow(properties) {
  return properties.rows.find((row) => row.label === t('workbench.properties.segments'))
}

function recordingFetch(respond = () => ({ ok: true, status: 200, json: async () => ({ ok: true }) })) {
  const calls = []
  const fetch = async (url, init = {}) => {
    calls.push({ url, body: init.body === undefined ? undefined : JSON.parse(init.body) })
    return respond(url, init)
  }
  return { calls, fetch }
}

test('细分段数：只读回显当前值（缺省 1 段），没有输入框 / 保存按钮', () => {
  const properties = buildProperties({
    document: documentWithSegments(3, 4),
    selection: { kind: 'member', id: 3 },
  })
  assert.equal(segmentsRow(properties)?.value, t('workbench.properties.segments.unit', { count: '4' }))
  assert.equal(properties.segmentsEdit, undefined, '不再返回可编辑区块')

  const root = renderDom(
    renderProperties({ document: documentWithSegments(3, 4), selection: { kind: 'member', id: 3 } }),
    createStubDocument(),
  )
  assert.equal(editControls(root).length, 0)
})

test('细分段数：非 frame（面 / 体块）不出现段数行', () => {
  for (const kind of ['surface', 'solid']) {
    const document = sampleDocument()
    document.members[2] = { ...document.members[2], kind }
    const properties = buildProperties({ document, selection: { kind: 'member', id: 3 } })
    assert.equal(segmentsRow(properties), undefined, `${kind} 不应有段数行`)
    assert.equal(buildMemberSegmentsEdit({}, { id: 3, kind }), undefined)
  }
})

test('细分段数：多选显示公共值 / 多个值，且不出现编辑控件', () => {
  const view = {
    document: sampleDocument(),
    selection: { kind: 'member', id: 1 },
    selectionSet: { members: [1, 3], nodes: [] },
  }
  const same = buildProperties(view)
  assert.equal(
    segmentsRow(same)?.value,
    t('workbench.properties.segments.unit', { count: '1' }),
  )
  assert.equal(same.segmentsEdit, undefined, '多选不编辑')

  const mixedDocument = sampleDocument()
  mixedDocument.members = mixedDocument.members.map((member) =>
    member.id === 1 ? { ...member, segments: 3 } : member,
  )
  const different = buildProperties({ ...view, document: mixedDocument })
  assert.equal(segmentsRow(different)?.value, t('workbench.properties.segments.multi-different'))
})

test('细分段数：纯函数 getter / 解析器边界', () => {
  assert.equal(MEMBER_SEGMENTS_MIN, 1)
  assert.equal(MEMBER_SEGMENTS_MAX, 64)
  assert.equal(parseSegmentsInput('1'), 1)
  assert.equal(parseSegmentsInput('64'), 64)
  assert.equal(parseSegmentsInput(' 12 '), 12)
  for (const value of ['', '0', '65', '1.5', 'abc', '1e2', '-3', null, undefined]) {
    assert.equal(parseSegmentsInput(value), undefined, `${String(value)} 必须非法`)
  }
  assert.equal(buildMemberSegmentsEdit({}, { id: 3, kind: 'surface' }), undefined)
})

test('细分段数：submitMemberSegments 锁定态零请求（「指定」对话框复用的闸门）', async () => {
  const { calls, fetch } = recordingFetch()
  const result = await submitMemberSegments({ locked: true, api: { fetch } }, 3, 4)
  assert.equal(result.ok, false)
  assert.equal(result.error.code, 'model-locked')
  assert.equal(calls.length, 0)
})
