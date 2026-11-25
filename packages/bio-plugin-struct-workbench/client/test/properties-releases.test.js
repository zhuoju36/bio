/**
 * 属性面板「端部释放」：交互规则 + 机构前置 + 锁定闸门 + 多选公共状态。
 *
 * 这些用例锁的是**决策点**，不是"界面上有 12 个方块"：
 *
 *  - 勾选/取消必须走 `POST /api/struct/members` 的既有编辑命令（可撤销、锁定拦截），
 *    而不是直接改 store；
 *  - 两端同名平动 / 扭转的**对端**复选框必须禁用并给可操作 tooltip；弯曲 ry/rz
 *    两端释放是标准铰，不能误禁；
 *  - 全部取消写 `releases: null`（删除字段），不写空数组；
 *  - 板 / 墙不出现区块，锁定态保留控件但禁用且零请求；
 *  - 多选只显示公共状态，部分选中是 indeterminate，点击把同一意图应用到全部。
 */
import assert from 'node:assert/strict'
import { test } from 'node:test'

import { t } from '../i18n.js'
import {
  RELEASE_DOFS,
  buildProperties,
  isFrameMemberKind,
  memberReleaseDofs,
  releaseDocumentValue,
  renderProperties,
} from '../properties.js'
import { collectElements, createStubDocument } from './dom-stub.js'
import { renderDom } from '../vdom.js'
import { sampleDocument } from './fixtures.js'

/** 在文档里给某根构件加 releases（不动其它字段）。 */
function documentWithReleases(memberId, releases) {
  const document = sampleDocument()
  document.members = document.members.map((member) =>
    member.id === memberId ? { ...member, releases } : member,
  )
  return document
}

/** 面板里按 `data-end` + `data-dof` 找复选框。 */
function checkbox(root, end, dof) {
  return collectElements(
    root,
    (element) => element.dataset?.role === 'release-checkbox' && element.dataset?.end === end && element.dataset?.dof === dof,
  )[0]
}

function allCheckboxes(root) {
  return collectElements(root, (element) => element.dataset?.role === 'release-checkbox')
}

function statusText(root) {
  return collectElements(root, (element) => element.dataset?.role === 'release-status')[0]?.textContent ?? ''
}

function noteText(root) {
  return collectElements(root, (element) => element.dataset?.role === 'release-note')[0]?.textContent ?? ''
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


test('端部释放：选中 frame 构件显示 2×6 复选框，已释放分量被勾选', () => {
  const document = documentWithReleases(3, { i: ['ry', 'rz'] })
  const properties = buildProperties({ document, selection: { kind: 'member', id: 3 } })
  assert.ok(properties.releasesEdit, '应有 releasesEdit')

  const root = renderDom(renderProperties({ document, selection: { kind: 'member', id: 3 } }), createStubDocument())
  const boxes = allCheckboxes(root)
  assert.equal(boxes.length, 12)
  assert.equal(checkbox(root, 'i', 'ry').checked, true)
  assert.equal(checkbox(root, 'i', 'rz').checked, true)
  assert.equal(checkbox(root, 'i', 'ux').checked, false)
  assert.equal(checkbox(root, 'j', 'ry').checked, false)
  // 两端同时释放弯曲是标准铰：对端 ry 不禁用。
  assert.equal(checkbox(root, 'j', 'ry').disabled, false)
})

test('端部释放：机构规则——对端同名平动 / 扭转禁用并给 tooltip，ry/rz 不禁用', () => {
  const document = documentWithReleases(3, { i: ['ux', 'uy', 'uz', 'rx', 'ry', 'rz'] })
  const root = renderDom(renderProperties({ document, selection: { kind: 'member', id: 3 } }), createStubDocument())
  for (const dof of ['ux', 'uy', 'uz', 'rx']) {
    const box = checkbox(root, 'j', dof)
    assert.equal(box.disabled, true, `j 端 ${dof} 应禁用（i 端已释放）`)
    assert.equal(box.title, t('workbench.properties.releases.mechanism-tip'), `${dof} 应给机构 tooltip`)
  }
  for (const dof of ['ry', 'rz']) {
    assert.equal(checkbox(root, 'j', dof).disabled, false, `j 端 ${dof} 是标准铰，不能禁用`)
  }
  // 反方向同理：只释放 j 端时，i 端同名平动禁用。
  const reversed = documentWithReleases(3, { j: ['ux'] })
  const reverseRoot = renderDom(
    renderProperties({ document: reversed, selection: { kind: 'member', id: 3 } }),
    createStubDocument(),
  )
  assert.equal(checkbox(reverseRoot, 'i', 'ux').disabled, true)
  assert.equal(checkbox(reverseRoot, 'i', 'ry').disabled, false)
})

test('端部释放：勾选写回 releases（走 /api/struct/members 命令）并刷新', async () => {
  const document = documentWithReleases(3, { i: ['ry'] })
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
  checkbox(root, 'i', 'rz').dispatch('change')
  await flush()

  assert.equal(calls.length, 1)
  assert.equal(calls[0].url, '/api/struct/members')
  assert.deepEqual(calls[0].body, {
    action: 'update',
    id: 3,
    member: { releases: { i: ['ry', 'rz'] } },
  })
  assert.equal(refreshed, 1, '成功后必须 refresh 面板')
})

test('端部释放：取消最后一个释放写 releases:null（删除字段，不写空数组）', async () => {
  const document = documentWithReleases(3, { i: ['ry'] })
  const { calls, fetch } = recordingFetch()
  const view = { document, selection: { kind: 'member', id: 3 }, api: { fetch }, refresh: () => {} }
  const root = renderDom(renderProperties(view), createStubDocument())
  checkbox(root, 'i', 'ry').dispatch('change')
  await flush()
  assert.deepEqual(calls[0].body.member, { releases: null })
})

test('端部释放：服务端拒绝时显示原文，不 refresh（保留可诊断原因）', async () => {
  const document = documentWithReleases(3, { i: ['ry'] })
  const { fetch } = recordingFetch(() => ({
    ok: false,
    status: 400,
    json: async () => ({
      ok: false,
      issues: [{ code: 'member-release-mechanism', message: '两端同时释放会构成机构' }],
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
  checkbox(root, 'j', 'ry').dispatch('change')
  await flush()
  assert.equal(statusText(root), '两端同时释放会构成机构')
  assert.equal(refreshed, 0)
})

test('端部释放：锁定态保留控件但禁用、显示原因，点击不发请求', async () => {
  const document = documentWithReleases(3, { i: ['ry'] })
  const { calls, fetch } = recordingFetch()
  const view = {
    document,
    selection: { kind: 'member', id: 3 },
    locked: true,
    api: { fetch },
    refresh: () => {},
  }
  const root = renderDom(renderProperties(view), createStubDocument())
  const boxes = allCheckboxes(root)
  assert.equal(boxes.length, 12, '锁定不隐藏区块')
  assert.ok(boxes.every((box) => box.disabled === true), '锁定态全部禁用')
  assert.match(noteText(root), /模型已锁定/)
  // 真实浏览器里 disabled 元素不派发 change；测试替身仍派发，handler 必须自己拦住。
  boxes[0].dispatch('change')
  await flush()
  assert.equal(calls.length, 0, '锁定态零写请求')
})

test('端部释放：非 frame 构件（板 / 墙）不出现区块与复选框', () => {
  for (const kind of ['surface', 'surface', 'solid']) {
    assert.equal(isFrameMemberKind(kind), false)
    const document = sampleDocument()
    document.members[2] = { ...document.members[2], kind }
    const properties = buildProperties({ document, selection: { kind: 'member', id: 3 } })
    assert.equal(properties.releasesEdit, undefined, `${kind} 不应有 releasesEdit`)
    const root = renderDom(renderProperties({ document, selection: { kind: 'member', id: 3 } }), createStubDocument())
    assert.equal(allCheckboxes(root).length, 0, `${kind} 不应渲染复选框`)
  }
  for (const kind of ['frame', 'frame', 'frame', 'frame']) assert.equal(isFrameMemberKind(kind), true)
})

test('端部释放：多选只显示公共状态，部分选中是 indeterminate，点击应用到全部', async () => {
  const document = sampleDocument()
  document.members = document.members.map((member) => {
    if (member.id === 3) return { ...member, releases: { i: ['ry'] } }
    if (member.id === 4) return { ...member, releases: { i: ['ry', 'rz'] } }
    return member
  })
  const multiView = {
    document,
    selection: { kind: 'member', id: 3 },
    selectionSet: { members: [3, 4], nodes: [] },
  }
  const properties = buildProperties(multiView)
  assert.ok(properties.releasesEdit, '多选应有公共释放状态')
  assert.equal(properties.releasesEdit.memberCount, 2)

  const root = renderDom(renderProperties(multiView), createStubDocument())
  assert.equal(checkbox(root, 'i', 'ry').checked, true, '两端都释放 → checked')
  assert.equal(checkbox(root, 'i', 'rz').checked, false)
  assert.equal(checkbox(root, 'i', 'rz').indeterminate, true, '只有一根释放 → indeterminate')

  const { calls, fetch } = recordingFetch()
  const view = { ...multiView, api: { fetch }, refresh: () => {} }
  const editRoot = renderDom(renderProperties(view), createStubDocument())
  checkbox(editRoot, 'i', 'rz').dispatch('change')
  await flush()
  assert.equal(calls.length, 2, '多选写回逐构件一次编辑命令')
  assert.deepEqual(calls.map((call) => call.body.id), [3, 4])
  assert.deepEqual(calls[0].body.member, { releases: { i: ['ry', 'rz'] } }, '半选点一下 = 全部勾上')
  assert.deepEqual(calls[1].body.member, { releases: { i: ['ry', 'rz'] } })
})

test('端部释放：畸形 releases 不抛异常，只认已知分量并按固定顺序', () => {
  const document = sampleDocument()
  document.members[2] = {
    ...document.members[2],
    releases: { i: ['rz', 'mz', 'rz', null], j: 'ry' },
  }
  const properties = buildProperties({ document, selection: { kind: 'member', id: 3 } })
  assert.ok(properties.releasesEdit)
  assert.deepEqual(memberReleaseDofs(document.members[2]), { i: ['rz'], j: [] })
  const root = renderDom(renderProperties({ document, selection: { kind: 'member', id: 3 } }), createStubDocument())
  assert.equal(checkbox(root, 'i', 'rz').checked, true)
  assert.equal(checkbox(root, 'i', 'mz'), undefined, '未知分量不生成复选框')
})

test('端部释放：releaseDocumentValue 两端都空 → null，固定顺序且不写空端', () => {
  assert.equal(releaseDocumentValue({ i: [], j: [] }), null)
  assert.deepEqual(releaseDocumentValue({ i: ['ry'], j: [] }), { i: ['ry'] })
  assert.deepEqual(releaseDocumentValue({ i: [], j: ['rz'] }), { j: ['rz'] })
  assert.equal(RELEASE_DOFS.length, 6)
})

test('端部释放：不冒充「部分释放」——单选不产生 indeterminate', () => {
  const document = documentWithReleases(3, { i: ['ry'] })
  const root = renderDom(renderProperties({ document, selection: { kind: 'member', id: 3 } }), createStubDocument())
  assert.equal(checkbox(root, 'j', 'ry').indeterminate, false)
  assert.equal(checkbox(root, 'i', 'ry').indeterminate, false)
})
