/**
 * 属性面板「细分段数」（`DocumentMember.segments`）：
 * 输入 / 行内校验 / 既有编辑命令 / 锁定闸门 / 多选公共值。
 *
 * 这些用例锁的是**决策点**：
 *  - 只有 frame 出现区块与输入框；
 *  - 非法值（空 / 小数 / 0 / 65）在本地拦下，零请求；
 *  - 合法值走 `POST /api/struct/members` 的既有命令（可撤销、文档事件、
 *    与求解互斥都在服务端 `edit()`）；
 *  - 服务端写入后若文档校验报冲突（双向板虚面导荷），必须按失败显示，
 *    不能让用户以为细分已生效；
 *  - 锁定态保留控件但零请求，并说明原因。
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

function inputOf(root) {
  return collectElements(root, (element) => element.dataset?.field === 'member-segments')[0]
}

function saveButton(root) {
  return collectElements(root, (element) => element.dataset?.action === 'save-member-segments')[0]
}

function statusText(root) {
  return collectElements(root, (element) => element.dataset?.role === 'segments-status')[0]?.textContent ?? ''
}

/** 记录请求的 fetch 替身（默认成功）。 */
function recordingFetch(respond = () => ({ ok: true, status: 200, json: async () => ({ ok: true }) })) {
  const calls = []
  const fetch = async (url, init = {}) => {
    calls.push({ url, body: init.body === undefined ? undefined : JSON.parse(init.body) })
    return respond(url, init)
  }
  return { calls, fetch }
}

function flush() {
  return new Promise((resolve) => setTimeout(resolve, 0))
}

test('细分段数：frame 构件显示输入框与当前值（缺省 1 段）', () => {
  const document = sampleDocument()
  const properties = buildProperties({ document, selection: { kind: 'member', id: 3 } })
  assert.ok(properties.segmentsEdit, 'frame 必须有 segmentsEdit')
  assert.equal(properties.segmentsEdit.value, 1)
  const row = properties.rows.find(
    (item) => item.label === t('workbench.properties.segments'),
  )
  assert.equal(row?.value, t('workbench.properties.segments.unit', { count: '1' }))

  const root = renderDom(
    renderProperties({ document, selection: { kind: 'member', id: 3 } }),
    createStubDocument(),
  )
  assert.equal(inputOf(root)?.value, '1')
  assert.ok(saveButton(root), '必须有「保存」按钮')
})

test('细分段数：已有 segments=4 时输入框回显 4，行内显示 4 段', () => {
  const document = documentWithSegments(3, 4)
  const properties = buildProperties({ document, selection: { kind: 'member', id: 3 } })
  assert.equal(properties.segmentsEdit.value, 4)
  const root = renderDom(
    renderProperties({ document, selection: { kind: 'member', id: 3 } }),
    createStubDocument(),
  )
  assert.equal(inputOf(root).value, '4')
})

test('细分段数：非 frame（面 / 体块）不出现区块，也不渲染输入框', () => {
  const document = sampleDocument()
  document.members[2] = { ...document.members[2], kind: 'surface' }
  const properties = buildProperties({ document, selection: { kind: 'member', id: 3 } })
  assert.equal(properties.segmentsEdit, undefined)
  const root = renderDom(
    renderProperties({ document, selection: { kind: 'member', id: 3 } }),
    createStubDocument(),
  )
  assert.equal(inputOf(root), undefined)
})

test('细分段数：非法值（空 / 小数 / 0 / 65 / 文本）行内报错，零请求', async () => {
  for (const text of ['', '0', '65', '2.5', 'abc', '-1']) {
    const document = documentWithSegments(3, 4)
    const { calls, fetch } = recordingFetch()
    const view = {
      document,
      selection: { kind: 'member', id: 3 },
      api: { fetch },
      refresh: () => {},
    }
    const root = renderDom(renderProperties(view), createStubDocument())
    inputOf(root).value = text
    saveButton(root).dispatch('click')
    await flush()
    assert.equal(calls.length, 0, `输入 ${JSON.stringify(text)} 不该发请求`)
    assert.equal(statusText(root), t('workbench.properties.segments.invalid'))
    assert.equal(inputOf(root).dataset.invalid, 'true')
  }
})

test('细分段数：合法值走 /api/struct/members 既有命令并刷新', async () => {
  const document = documentWithSegments(3, 3)
  const { calls, fetch } = recordingFetch()
  let refreshed = 0
  const view = {
    document,
    selection: { kind: 'member', id: 3 },
    api: { fetch },
    refresh: () => {
      refreshed += 1
    },
  }
  const root = renderDom(renderProperties(view), createStubDocument())
  inputOf(root).value = '4'
  saveButton(root).dispatch('click')
  await flush()

  assert.equal(calls.length, 1)
  assert.equal(calls[0].url, '/api/struct/members')
  assert.deepEqual(calls[0].body, { action: 'update', id: 3, member: { segments: 4 } })
  assert.equal(statusText(root), t('workbench.properties.segments.saved'))
  assert.equal(refreshed, 1, '成功后必须 refresh 面板')
})

test('细分段数：回车提交（与点「保存」同一路径）', async () => {
  const document = documentWithSegments(3, 3)
  const { calls, fetch } = recordingFetch()
  const view = {
    document,
    selection: { kind: 'member', id: 3 },
    api: { fetch },
    refresh: () => {},
  }
  const root = renderDom(renderProperties(view), createStubDocument())
  inputOf(root).value = '4'
  inputOf(root).dispatch('keydown', { key: 'Enter' })
  await flush()
  assert.equal(calls.length, 1)
  assert.deepEqual(calls[0].body.member, { segments: 4 })
})

test('细分段数：与当前值相同 → 不发请求，提示没有改动', async () => {
  const document = documentWithSegments(3, 4)
  const { calls, fetch } = recordingFetch()
  const view = {
    document,
    selection: { kind: 'member', id: 3 },
    api: { fetch },
    refresh: () => {},
  }
  const root = renderDom(renderProperties(view), createStubDocument())
  saveButton(root).dispatch('click')
  await flush()
  assert.equal(calls.length, 0)
  assert.equal(statusText(root), t('workbench.properties.segments.unchanged'))
})

test('细分段数：锁定态保留控件但零请求，并显示锁定原因', async () => {
  const document = documentWithSegments(3, 3)
  const { calls, fetch } = recordingFetch()
  const view = {
    document,
    selection: { kind: 'member', id: 3 },
    locked: true,
    api: { fetch },
    refresh: () => {},
  }
  const root = renderDom(renderProperties(view), createStubDocument())
  assert.ok(inputOf(root), '锁定不隐藏输入框')
  inputOf(root).value = '4'
  saveButton(root).dispatch('click')
  await flush()
  assert.equal(calls.length, 0, '锁定态零写请求')
  assert.match(statusText(root), /锁定/)
})

test('细分段数：服务端拒绝时显示原文，不刷新', async () => {
  const document = documentWithSegments(3, 3)
  const { fetch } = recordingFetch(() => ({
    ok: false,
    status: 400,
    json: async () => ({
      ok: false,
      issues: [{ code: 'member-segments-invalid', message: '细分段数必须是 1–64 的整数' }],
    }),
  }))
  let refreshed = 0
  const view = {
    document,
    selection: { kind: 'member', id: 3 },
    api: { fetch },
    refresh: () => {
      refreshed += 1
    },
  }
  const root = renderDom(renderProperties(view), createStubDocument())
  inputOf(root).value = '4'
  saveButton(root).dispatch('click')
  await flush()
  assert.equal(statusText(root), '细分段数必须是 1–64 的整数')
  assert.equal(refreshed, 0)
})

test('细分段数：服务端 ok 但文档校验报冲突 → 按失败显示并刷新', async () => {
  const document = documentWithSegments(3, 3)
  const conflict = '构件 3 参与双向板虚面导荷切分，不能叠加 segments'
  const { fetch } = recordingFetch(() => ({
    ok: true,
    status: 200,
    json: async () => ({
      ok: true,
      issues: [
        { code: 'member-segments-load-only-split-conflict', severity: 'error', message: conflict },
      ],
    }),
  }))
  let refreshed = 0
  const view = {
    document,
    selection: { kind: 'member', id: 3 },
    api: { fetch },
    refresh: () => {
      refreshed += 1
    },
  }
  const root = renderDom(renderProperties(view), createStubDocument())
  inputOf(root).value = '4'
  saveButton(root).dispatch('click')
  await flush()
  assert.equal(statusText(root), conflict)
  assert.equal(refreshed, 1, '写后校验冲突也要刷新，让问题清单可见')
})

test('细分段数：变截面构件显示警告并阻止保存（零请求）', async () => {
  const document = sampleDocument()
  document.members[2] = { ...document.members[2], taper: { kind: 'linear', stations: [] } }
  const { calls, fetch } = recordingFetch()
  const view = {
    document,
    selection: { kind: 'member', id: 3 },
    api: { fetch },
    refresh: () => {},
  }
  const root = renderDom(renderProperties(view), createStubDocument())
  const warning = collectElements(
    root,
    (element) => element.dataset?.role === 'segments-taper',
  )[0]
  assert.ok(warning, '变截面必须有"不支持叠加"的说明')
  inputOf(root).value = '4'
  saveButton(root).dispatch('click')
  await flush()
  assert.equal(calls.length, 0)
  assert.equal(statusText(root), t('workbench.properties.segments.taper'))
})

test('细分段数：多选显示公共值 / 多个值，且不出现编辑控件', () => {
  const view = {
    document: sampleDocument(),
    selection: { kind: 'member', id: 1 },
    selectionSet: { members: [1, 3], nodes: [] },
  }
  const same = buildProperties(view)
  const sameRow = same.rows.find(
    (item) => item.label === t('workbench.properties.segments'),
  )
  assert.equal(sameRow?.value, t('workbench.properties.segments.unit', { count: '1' }))
  assert.equal(same.segmentsEdit, undefined, '多选不编辑')

  const mixedDocument = sampleDocument()
  mixedDocument.members = mixedDocument.members.map((member) =>
    member.id === 1 ? { ...member, segments: 3 } : member,
  )
  const different = buildProperties({ ...view, document: mixedDocument })
  const differentRow = different.rows.find(
    (item) => item.label === t('workbench.properties.segments'),
  )
  assert.equal(differentRow?.value, t('workbench.properties.segments.multi-different'))
})

test('细分段数：纯函数 getter / 解析器边界', async () => {
  assert.equal(MEMBER_SEGMENTS_MIN, 1)
  assert.equal(MEMBER_SEGMENTS_MAX, 64)
  assert.equal(parseSegmentsInput('1'), 1)
  assert.equal(parseSegmentsInput('64'), 64)
  assert.equal(parseSegmentsInput(' 12 '), 12)
  for (const value of ['', '0', '65', '1.5', 'abc', '1e2', '-3', null, undefined]) {
    assert.equal(parseSegmentsInput(value), undefined, `${String(value)} 必须非法`)
  }
  assert.equal(buildMemberSegmentsEdit({}, { id: 3, kind: 'surface' }), undefined)

  // 直接调 submitMemberSegments：锁定态不发 fetch，并给出原因。
  const { calls, fetch } = recordingFetch()
  const result = await submitMemberSegments(
    { locked: true, api: { fetch } },
    3,
    4,
  )
  assert.equal(result.ok, false)
  assert.equal(result.error.code, 'model-locked')
  assert.equal(calls.length, 0)
})
