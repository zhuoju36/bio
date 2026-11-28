/**
 * 属性面板「端部释放」的**只读回显** + 释放数据层（P7.3.2）。
 *
 * 编辑入口已迁到「指定 → 框架 → 端部释放…」：属性面板不得再有复选框 /
 * 保存按钮，也不得发写请求。这里锁两类决策点：
 *
 *  - 只读值必须看得到（单根 `i: ry,rz · j: —`；多选不同写"多个值"）；
 *  - `memberReleaseDofs` / `releaseDocumentValue` / `buildMemberReleasesEdit`
 *    仍按固定顺序、只认已知分量，且两端同名平动 / 扭转的机构标记仍在
 *    （对话框用它禁用会构成机构的组合）。
 */
import assert from 'node:assert/strict'
import { test } from 'node:test'

import { t } from '../i18n.js'
import {
  RELEASE_DOFS,
  buildMemberReleasesEdit,
  buildProperties,
  isFrameMemberKind,
  memberReleaseDofs,
  releaseDocumentValue,
  renderProperties,
} from '../properties.js'
import { collectElements, createStubDocument, vnodeText } from './dom-stub.js'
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

/** 属性面板里会写文档的控件（输入框 / 复选框 / 保存按钮）。 */
function editControls(root) {
  return collectElements(root, (element) => {
    if (element.tagName === 'INPUT' || element.tagName === 'SELECT' || element.tagName === 'TEXTAREA') {
      return true
    }
    const action = element.dataset?.action
    return typeof action === 'string' && /^save-|^apply-|^clear-/.test(action)
  })
}

function releaseRow(properties) {
  return properties.rows.find((row) => row.label === t('workbench.properties.releases'))
}

test('端部释放：属性面板只读回显单根释放（i: ry,rz · j: —），没有复选框', () => {
  const document = documentWithReleases(3, { i: ['ry', 'rz'] })
  const view = { document, selection: { kind: 'member', id: 3 } }
  const properties = buildProperties(view)
  assert.equal(properties.releasesEdit, undefined, '不再返回可编辑区块')
  assert.match(releaseRow(properties)?.value ?? '', /i[：:]\s*ry,rz/)
  assert.match(releaseRow(properties)?.value ?? '', /j[：:]\s*—/)

  const root = renderDom(renderProperties(view), createStubDocument())
  assert.equal(editControls(root).length, 0, '不得有复选框 / 保存按钮')
  assert.doesNotMatch(vnodeText(renderProperties(view)), /release-checkbox/)
})

test('端部释放：多选只读显示共同状态，不同写「多个值」', () => {
  const document = sampleDocument()
  document.members = document.members.map((member) => {
    if (member.id === 3) return { ...member, releases: { i: ['ry'] } }
    if (member.id === 4) return { ...member, releases: { i: ['ry', 'rz'] } }
    return member
  })
  const view = {
    document,
    selection: { kind: 'member', id: 3 },
    selectionSet: { members: [3, 4], nodes: [] },
  }
  const properties = buildProperties(view)
  assert.match(releaseRow(properties)?.value ?? '', /i[：:]\s*多个值/)
  assert.match(releaseRow(properties)?.value ?? '', /j[：:]\s*—/)
  const root = renderDom(renderProperties(view), createStubDocument())
  assert.equal(editControls(root).length, 0)
})

test('端部释放：锁定态仍是只读展示（没有可点控件可禁用）', () => {
  const document = documentWithReleases(3, { j: ['rz'] })
  const root = renderDom(
    renderProperties({ document, selection: { kind: 'member', id: 3 }, locked: true }),
    createStubDocument(),
  )
  assert.equal(editControls(root).length, 0)
  const properties = buildProperties({ document, selection: { kind: 'member', id: 3 }, locked: true })
  assert.match(releaseRow(properties)?.value ?? '', /j[：:]\s*rz/)
})

test('端部释放：非 frame 构件（面 / 体块）不出现释放行', () => {
  for (const kind of ['surface', 'solid']) {
    assert.equal(isFrameMemberKind(kind), false)
    const document = sampleDocument()
    document.members[2] = { ...document.members[2], kind }
    const properties = buildProperties({ document, selection: { kind: 'member', id: 3 } })
    assert.equal(releaseRow(properties), undefined, `${kind} 不应有释放行`)
  }
  assert.equal(isFrameMemberKind('frame'), true)
})

test('端部释放数据层：只认已知分量、固定顺序、两端空写 null', () => {
  const document = sampleDocument()
  document.members[2] = {
    ...document.members[2],
    releases: { i: ['rz', 'mz', 'rz', null], j: 'ry' },
  }
  assert.deepEqual(memberReleaseDofs(document.members[2]), { i: ['rz'], j: [] })
  assert.equal(releaseDocumentValue({ i: [], j: [] }), null)
  assert.deepEqual(releaseDocumentValue({ i: ['ry'], j: [] }), { i: ['ry'] })
  assert.deepEqual(releaseDocumentValue({ i: [], j: ['rz'] }), { j: ['rz'] })
  assert.equal(RELEASE_DOFS.length, 6)
})

test('端部释放数据层：多选公共态 + 部分选中 mixed + 机构标记（对话框前置）', () => {
  const members = [
    { ...sampleDocument().members[2], releases: { i: ['ux', 'ry'] } },
    { ...sampleDocument().members[2], releases: { i: ['ry'] } },
  ]
  const edit = buildMemberReleasesEdit({ document: sampleDocument() }, members)
  assert.ok(edit)
  assert.equal(edit.memberCount, 2)
  // ry 两端都释放 → checked；ux 只一根 → mixed。
  assert.equal(edit.ends.i.ry.checked, true)
  assert.equal(edit.ends.i.ux.mixed, true)
  // 对端同名平动在机制规则下禁用（与校验器同一口径）。
  assert.equal(edit.ends.j.ux.disabled, true)
  assert.equal(edit.ends.j.ry.disabled, false, 'ry 两端释放是标准铰')
})
