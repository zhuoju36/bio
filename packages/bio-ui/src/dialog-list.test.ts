import assert from 'node:assert/strict'
import { test } from 'node:test'

import {
  DIALOG_LIST_STYLES,
  DialogListPane,
} from './dialog-list.ts'
import { StubDocument, byClassOne, stub } from './test-dom.ts'

function asDoc(doc: StubDocument): Document {
  return doc as unknown as Document
}

function asElement(node: unknown): HTMLElement {
  return node as unknown as HTMLElement
}

test('DialogListPane：标题行固定、列表体独立，条目自动带共享观感类', () => {
  const doc = new StubDocument()
  const action = asElement(doc.createElement('button'))
  const item = asElement(doc.createElement('button'))
  item.textContent = '恒载工况'
  const pane = DialogListPane(
    {
      title: '工况（1）',
      actions: [action],
      children: [item],
      emptyText: '还没有工况',
      className: 'case-list-pane',
      listClassName: 'case-list',
      emptyClassName: 'case-list-empty',
    },
    { doc: asDoc(doc) },
  )
  const root = stub(pane.element)
  assert.ok(root.classList.contains('bio-dialog-list-pane'))
  assert.ok(root.classList.contains('case-list-pane'))
  assert.equal(root.getAttribute('aria-labelledby'), pane.titleElement.id)

  const header = byClassOne(root, 'bio-dialog-list-header')
  assert.ok(header !== undefined)
  assert.equal(byClassOne(root, 'bio-dialog-list-title')?.textContent, '工况（1）')
  assert.equal(byClassOne(root, 'bio-dialog-list-actions')?.childNodes.length, 1)
  const list = byClassOne(root, 'bio-dialog-list')
  assert.ok(list !== undefined)
  assert.ok(list.classList.contains('case-list'))
  assert.equal(list.childNodes[0], item)
  assert.ok(stub(item).classList.contains('bio-dialog-list-item'))
  assert.equal(byClassOne(root, 'bio-dialog-list-empty')?.hidden, true)
})

test('DialogListPane：空列表显示说明，setItems / setTitle / setActions 只更新对应区域', () => {
  const doc = new StubDocument()
  const pane = DialogListPane(
    {
      title: '样式（0）',
      children: [],
      emptyText: '还没有样式',
      emptyClassName: 'case-list-empty',
    },
    { doc: asDoc(doc) },
  )
  const root = stub(pane.element)
  const list = byClassOne(root, 'bio-dialog-list')
  const empty = byClassOne(root, 'bio-dialog-list-empty')
  assert.equal(empty?.hidden, false)
  assert.equal(empty?.textContent, '还没有样式')
  assert.ok(empty?.classList.contains('case-list-empty'))
  assert.equal(list?.childNodes.length, 1)

  const itemA = asElement(doc.createElement('button'))
  const itemB = asElement(doc.createElement('button'))
  pane.setItems([itemA, itemB])
  assert.equal(list?.childNodes[0], itemA)
  assert.equal(list?.childNodes[1], itemB)
  assert.equal(list?.childNodes.length, 3, '两个条目 + 隐藏的空态节点')
  assert.equal(empty?.hidden, true)

  const action = asElement(doc.createElement('button'))
  pane.setActions([action])
  assert.equal(byClassOne(root, 'bio-dialog-list-actions')?.childNodes.length, 1)
  assert.equal(byClassOne(root, 'bio-dialog-list-actions')?.hidden, false)
  pane.setActions([])
  assert.equal(byClassOne(root, 'bio-dialog-list-actions')?.hidden, true)

  pane.setTitle('样式（2）')
  assert.equal(byClassOne(root, 'bio-dialog-list-title')?.textContent, '样式（2）')

  pane.setItems([])
  assert.equal(empty?.hidden, false)
  pane.setEmpty('没有可用的样式')
  assert.equal(empty?.textContent, '没有可用的样式')
})

test('DialogListPane：update 切换宽栏，destroy 移除节点', () => {
  const doc = new StubDocument()
  const pane = DialogListPane({ title: '材料' }, { doc: asDoc(doc) })
  const root = stub(pane.element)
  assert.equal(root.classList.contains('bio-dialog-list-pane--wide'), false)
  pane.update({ title: '截面', wide: true })
  assert.equal(byClassOne(root, 'bio-dialog-list-title')?.textContent, '截面')
  assert.equal(root.classList.contains('bio-dialog-list-pane--wide'), true)
  pane.update({ wide: false })
  assert.equal(root.classList.contains('bio-dialog-list-pane--wide'), false)
  pane.destroy()
  assert.equal(pane.element.parentNode, null)
})

test('DialogListPane：共享样式固定标题行与列表 8px 间距，列表体独立滚动', () => {
  assert.match(
    DIALOG_LIST_STYLES,
    // 限定在同一个规则块内：跨块匹配时，删掉 height: 100% 还能拿后面
    // .bio-dialog-list-pane 的 max-height: 100% 来"凑数"，回归就查不出来。
    /\.bio-dialog-split \{[^}]*align-items: stretch;[^}]*height: 100%;/,
    '左右栏必须撑满对话框固定高度，滚动约束才落在各栏而不是整个 body',
  )
  assert.match(
    DIALOG_LIST_STYLES,
    /\.bio-dialog-list-header \{[\s\S]*?margin-bottom: var\(--bio-space-2\);/,
  )
  assert.match(DIALOG_LIST_STYLES, /\.bio-dialog-list-header \{[\s\S]*?flex-wrap: wrap;/)
  assert.match(
    DIALOG_LIST_STYLES,
    /\.bio-dialog-list-actions \{[\s\S]*?margin-left: auto;/,
  )
  assert.match(DIALOG_LIST_STYLES, /\.bio-dialog-list \{[\s\S]*?overflow: auto;/)
  assert.match(
    DIALOG_LIST_STYLES,
    /@media \(max-width: 760px\) \{[\s\S]*?\.bio-dialog-split \{[\s\S]*?flex-direction: column;/,
  )
  assert.match(
    DIALOG_LIST_STYLES,
    /\.bio-dialog-list-item\.is-active \{[\s\S]*?background: var\(--bio-accent-dim\);/,
  )
  assert.match(DIALOG_LIST_STYLES, /\.bio-dialog-list-empty \{[\s\S]*?color: var\(--bio-text-dim\);/)
})
