/**
 * Tree（P319）单测。
 *
 * 钉住迁移会依赖的六件事：
 *  1. `role=tree/treeitem`、`aria-level`、`aria-expanded`/`aria-selected`；
 *  2. 展开/折叠（箭头点击与 →/←）；
 *  3. 键盘 ↑/↓/Home/End/Enter、Space 多选、F2 重命名；
 *  4. 行内重命名提交/取消；尾部操作不触发行选中；
 *  5. `update()` 不重建根节点；`destroy()` 移除 DOM 并释放样式引用；
 *  6. 业务 `data-*`、图标、徽标、副标题原样落到行上。
 */
import assert from 'node:assert/strict'
import { test } from 'node:test'

import { Tree } from './tree.ts'
import type { TreeNode } from './tree.ts'
import { StubDocument, allElements, byClass, stub } from './test-dom.ts'

function makeDoc(): StubDocument {
  return new StubDocument()
}

function options(doc: StubDocument): { doc: Document } {
  return { doc: doc as unknown as Document }
}

function nodes(): readonly TreeNode[] {
  return [
    {
      id: 'group',
      label: '构件',
      icon: '▤',
      badge: '2',
      dataset: { 'data-item-kind': 'group', 'data-group-header': 'members' },
      children: [
        { id: 'm1', label: 'B1', detail: '300×600', dataset: { 'data-item-kind': 'member' } },
        { id: 'm2', label: 'B2' },
      ],
    },
    { id: 'node', label: '结点 #1' },
  ]
}

function item(doc: StubDocument, id: string): ReturnType<typeof stub> {
  const root = doc.body.childNodes[0]
  assert.ok(root, '树根应已挂到文档')
  const hits = byClass(root, 'bio-ui-tree-item').filter((element) => element.dataset.treeId === id)
  const hit = hits[0]
  assert.ok(hit, `找不到节点 ${id}`)
  return hit
}

function mount(doc: StubDocument, tree: { element: HTMLElement }): void {
  doc.body.append(stub(tree.element))
}

function key(node: ReturnType<typeof stub>, value: string): void {
  node.dispatch('keydown', { key: value })
}

test('Tree：role/aria 与图标、徽标、副标题、业务 data-*', () => {
  const doc = makeDoc()
  const tree = Tree(
    { nodes: nodes(), ariaLabel: '模型树', selectionMode: 'multiple', defaultExpanded: ['group'] },
    options(doc),
  )
  mount(doc, tree)
  const root = tree.element

  assert.equal(root.getAttribute('role'), 'tree')
  assert.equal(root.getAttribute('aria-label'), '模型树')
  assert.equal(root.getAttribute('aria-multiselectable'), 'true')
  assert.equal(byClass(root, 'bio-ui-tree-item').length, 4, '展开后 4 行')

  const group = item(doc, 'group')
  assert.equal(group.getAttribute('role'), 'treeitem')
  assert.equal(group.getAttribute('aria-level'), '1')
  assert.equal(group.getAttribute('aria-expanded'), 'true')
  assert.equal(group.getAttribute('data-group-header'), 'members', '调用方 data-* 原样落行')
  assert.equal(group.getAttribute('data-item-kind'), 'group')

  const label = byClass(group, 'bio-ui-tree-label')[0]
  assert.equal(label?.textContent, '构件')
  const icon = byClass(group, 'bio-ui-tree-icon')[0]
  assert.equal(icon?.textContent, '▤')
  const badge = byClass(group, 'bio-ui-tree-badge')[0]
  assert.equal(badge?.textContent, '2')

  const child = item(doc, 'm1')
  assert.equal(child.getAttribute('aria-level'), '2')
  const detail = byClass(child, 'bio-ui-tree-detail')[0]
  assert.equal(detail?.textContent, '300×600')
  assert.equal(child.getAttribute('data-item-kind'), 'member')
  tree.destroy()
})

test('Tree：点击箭头展开/折叠，回调收到节点与方向', () => {
  const doc = makeDoc()
  const events: Array<[string, boolean]> = []
  const tree = Tree(
    {
      nodes: nodes(),
      ariaLabel: '树',
      onExpandedChange: (id, expanded) => events.push([id, expanded]),
    },
    options(doc),
  )
  mount(doc, tree)
  assert.equal(byClass(tree.element, 'bio-ui-tree-item').length, 2, '默认折叠')

  const group = item(doc, 'group')
  const arrow = byClass(group, 'bio-ui-tree-arrow')[0]
  assert.ok(arrow)
  group.dispatch('click', { target: arrow })
  assert.equal(byClass(tree.element, 'bio-ui-tree-item').length, 4, '展开后出现子节点')
  assert.deepEqual(events, [['group', true]])

  const expandedGroup = item(doc, 'group')
  const expandedArrow = byClass(expandedGroup, 'bio-ui-tree-arrow')[0]
  assert.ok(expandedArrow)
  expandedGroup.dispatch('click', { target: expandedArrow })
  assert.equal(byClass(tree.element, 'bio-ui-tree-item').length, 2, '再点折叠')
  assert.deepEqual(events, [
    ['group', true],
    ['group', false],
  ])
  tree.destroy()
})

test('Tree：键盘 ↑/↓ 在可见行间移动，→/← 进出父子，Home/End 到两端', () => {
  const doc = makeDoc()
  const activated: string[] = []
  const tree = Tree(
    {
      nodes: nodes(),
      ariaLabel: '树',
      defaultExpanded: ['group'],
      onActivate: (node) => activated.push(node.id),
    },
    options(doc),
  )
  mount(doc, tree)
  tree.focus()
  assert.equal(doc.activeElement, item(doc, 'group'), 'focus() 落在第一行')

  key(item(doc, 'group'), 'ArrowDown')
  assert.equal(doc.activeElement, item(doc, 'm1'), '↓ 到子节点')
  key(item(doc, 'm1'), 'ArrowDown')
  assert.equal(doc.activeElement, item(doc, 'm2'))
  key(item(doc, 'm2'), 'End')
  assert.equal(doc.activeElement, item(doc, 'node'))
  key(item(doc, 'node'), 'Home')
  assert.equal(doc.activeElement, item(doc, 'group'))

  // → 已展开：进入第一个子节点；← 叶子：回到父节点。
  key(item(doc, 'group'), 'ArrowRight')
  assert.equal(doc.activeElement, item(doc, 'm1'))
  key(item(doc, 'm1'), 'ArrowLeft')
  assert.equal(doc.activeElement, item(doc, 'group'))

  // ← 已展开：折叠；此时子节点不可见，↓ 直接落到下一个根节点。
  key(item(doc, 'group'), 'ArrowLeft')
  assert.equal(byClass(tree.element, 'bio-ui-tree-item').length, 2)
  key(item(doc, 'group'), 'ArrowDown')
  assert.equal(doc.activeElement, item(doc, 'node'))

  key(item(doc, 'node'), 'Enter')
  assert.deepEqual(activated, ['node'])
  tree.destroy()
})

test('Tree：单击选中（单选替换），多选 Space / Ctrl 点击切换', () => {
  const doc = makeDoc()
  const changes: Array<readonly string[]> = []
  const single = Tree(
    {
      nodes: nodes(),
      ariaLabel: '树',
      defaultExpanded: ['group'],
      onSelectionChange: (ids) => changes.push(ids),
    },
    options(doc),
  )
  mount(doc, single)
  const m1 = item(doc, 'm1')
  const row = byClass(m1, 'bio-ui-tree-row')[0]
  m1.dispatch('click', { target: row })
  assert.equal(item(doc, 'm1').getAttribute('aria-selected'), 'true')
  assert.deepEqual(changes.at(-1), ['m1'])
  m1.dispatch('click', { target: row })
  single.destroy()

  const multiDoc = makeDoc()
  const multiChanges: Array<readonly string[]> = []
  const multi = Tree(
    {
      nodes: nodes(),
      ariaLabel: '树',
      selectionMode: 'multiple',
      defaultExpanded: ['group'],
      onSelectionChange: (ids) => multiChanges.push(ids),
    },
    options(multiDoc),
  )
  mount(multiDoc, multi)
  multi.focus()
  key(item(multiDoc, 'group'), ' ')
  assert.deepEqual(multiChanges.at(-1), ['group'])
  const m2 = item(multiDoc, 'm2')
  m2.dispatch('click', { target: byClass(m2, 'bio-ui-tree-row')[0], ctrlKey: true })
  assert.deepEqual([...(multiChanges.at(-1) ?? [])].sort(), ['group', 'm2'])
  multi.destroy()
})

test('Tree：行内重命名（beginRename / F2）提交与取消', () => {
  const doc = makeDoc()
  const renames: Array<[string, string]> = []
  const tree = Tree(
    {
      nodes: nodes(),
      ariaLabel: '树',
      defaultExpanded: ['group'],
      onRename: (id, label) => renames.push([id, label]),
    },
    options(doc),
  )
  mount(doc, tree)

  tree.beginRename('m1')
  const input = byClass(tree.element, 'bio-ui-tree-rename')[0]
  assert.ok(input, '重命名输入框出现')
  assert.equal(input?.tagName, 'INPUT')
  stub(input).value = '  新名字  '
  stub(input).dispatch('keydown', { key: 'Enter' })
  assert.deepEqual(renames, [['m1', '新名字']], '提交时去掉首尾空白')

  // Esc 取消：不回调。
  tree.beginRename('m2')
  const input2 = byClass(tree.element, 'bio-ui-tree-rename')[0]
  stub(input2).value = '不要'
  stub(input2).dispatch('keydown', { key: 'Escape' })
  assert.deepEqual(renames, [['m1', '新名字']])

  // F2 进入重命名。
  tree.focus('node')
  key(item(doc, 'node'), 'F2')
  assert.equal(byClass(tree.element, 'bio-ui-tree-rename').length, 1)
  tree.destroy()
})

test('Tree：尾部操作不触发行选中；点击行则激活', () => {
  const doc = makeDoc()
  let deleted = 0
  let activated = 0
  const tree = Tree(
    {
      nodes: [
        {
          id: 'l1',
          label: '连接 #1',
          actions: [{ id: 'delete', label: '删除连接', onSelect: () => (deleted += 1) }],
        },
      ],
      ariaLabel: '树',
      onActivate: () => (activated += 1),
    },
    options(doc),
  )
  mount(doc, tree)
  const row = item(doc, 'l1')
  const action = byClass(row, 'bio-ui-tree-action')[0]
  assert.ok(action)
  // 真实 DOM：按钮自己的 click 先执行，再冒泡到行；行处理器据 data 标记跳过选中。
  action.dispatch('click')
  row.dispatch('click', { target: action })
  assert.equal(deleted, 1, '动作执行')
  assert.equal(activated, 0, '动作不触发行激活')
  assert.equal(item(doc, 'l1').getAttribute('aria-selected'), 'false')

  row.dispatch('click', { target: byClass(row, 'bio-ui-tree-row')[0] })
  assert.equal(activated, 1)
  tree.destroy()
})

test('Tree：update 不换根节点、className 只增减自己的 token、destroy 移除', () => {
  const doc = makeDoc()
  const tree = Tree({ nodes: nodes(), ariaLabel: '树', className: 'biz-a' }, options(doc))
  mount(doc, tree)
  const root = tree.element
  assert.ok(root.classList.contains('biz-a'))
  assert.ok(root.classList.contains('bio-ui-tree'))

  tree.update({ nodes: [{ id: 'x', label: 'X' }], className: 'biz-b' })
  assert.equal(tree.element, root, '根节点身份不变')
  assert.ok(!root.classList.contains('biz-a'))
  assert.ok(root.classList.contains('biz-b'))
  assert.ok(root.classList.contains('bio-ui-tree'), '结构类不被 className 删掉')
  assert.equal(byClass(root, 'bio-ui-tree-item').length, 1)

  tree.update({ selected: ['x'] })
  assert.equal(item(doc, 'x').getAttribute('aria-selected'), 'true', '受控选中生效')

  assert.ok(doc.getElementById('bio-ui.tree') !== null)
  tree.destroy()
  assert.equal(doc.getElementById('bio-ui.tree'), null, '最后一个句柄销毁后移除样式')
  assert.equal(allElements(doc.body).includes(stub(root)), false)
})

test('Tree：受控展开 + 选中回调（调用方写回）', () => {
  const doc = makeDoc()
  const expanded: Array<[string, boolean]> = []
  const tree = Tree(
    {
      nodes: nodes(),
      ariaLabel: '树',
      expanded: [],
      onExpandedChange: (id, next) => expanded.push([id, next]),
    },
    options(doc),
  )
  mount(doc, tree)
  assert.equal(byClass(tree.element, 'bio-ui-tree-item').length, 2)
  const group = item(doc, 'group')
  group.dispatch('click', { target: byClass(group, 'bio-ui-tree-arrow')[0] })
  assert.deepEqual(expanded, [['group', true]])
  // 受控：调用方没写回 expanded，树保持折叠。
  assert.equal(byClass(tree.element, 'bio-ui-tree-item').length, 2)
  tree.update({ expanded: ['group'] })
  assert.equal(byClass(tree.element, 'bio-ui-tree-item').length, 4)
  tree.destroy()
})

/* ── P324：A2 正确性 + B2 虚拟窗口 ─────────────────────────── */

test('Tree（A2）：update 后焦点仍在原来的行；折叠后焦点留在父行', () => {
  const doc = makeDoc()
  const tree = Tree(
    { nodes: nodes(), ariaLabel: '树', defaultExpanded: ['group'] },
    options(doc),
  )
  mount(doc, tree)
  const m1 = item(doc, 'm1')
  m1.focus()
  assert.equal(stub(doc.activeElement).dataset.treeId, 'm1')

  // 更新节点（父面板重绘）后，焦点应回到 m1。
  tree.update({ nodes: nodes() })
  assert.equal(stub(doc.activeElement).dataset.treeId, 'm1', 'update 后焦点不丢')

  // 聚焦子行按 ← 回到父行；父行折叠（←）后焦点仍在父行。
  const m2 = item(doc, 'm2')
  m2.focus()
  key(m2, 'ArrowLeft')
  assert.equal(stub(doc.activeElement).dataset.treeId, 'group')
  key(item(doc, 'group'), 'ArrowLeft')
  assert.equal(stub(doc.activeElement).dataset.treeId, 'group', '折叠后焦点留在被折叠的行')
  assert.equal(item(doc, 'group').tabIndex, 0)
  tree.destroy()
})

test('Tree（A2）：行内重命名失焦提交不抢焦点、不删点击目标', () => {
  const doc = makeDoc()
  const renamed: Array<[string, string]> = []
  const tree = Tree(
    {
      nodes: nodes(),
      ariaLabel: '树',
      defaultExpanded: ['group'],
      onRename: (id, label) => renamed.push([id, label]),
    },
    options(doc),
  )
  mount(doc, tree)
  tree.beginRename('m2')
  const renameInput = byClass(tree.element, 'bio-ui-tree-rename')[0]
  assert.ok(renameInput)
  renameInput.focus()

  // 用户在树外点了一个按钮：button 先拿到焦点，输入框随后 blur。
  const outside = doc.createElement('button')
  doc.body.append(outside)
  outside.focus()
  renameInput.value = 'B2-renamed'
  renameInput.dispatch('blur')

  assert.equal(stub(doc.activeElement), outside, '失焦提交后焦点留在用户点的元素上')
  assert.deepEqual(renamed, [['m2', 'B2-renamed']])
  assert.equal(allElements(tree.element).filter((el) => el.classList.contains('bio-ui-tree-rename')).length, 0)
  const label = byClass(item(doc, 'm2'), 'bio-ui-tree-label')[0]
  assert.equal(label?.textContent, 'B2-renamed', '标签原位更新')
  tree.destroy()
})

test('Tree（A2）：行内重命名期间 update 不重绘，结束后应用', () => {
  const doc = makeDoc()
  const tree = Tree(
    {
      nodes: nodes(),
      ariaLabel: '树',
      defaultExpanded: ['group'],
      defaultSelected: [],
      onRename: () => {},
    },
    options(doc),
  )
  mount(doc, tree)
  tree.beginRename('m1')
  const input = byClass(tree.element, 'bio-ui-tree-rename')[0]
  assert.ok(input)
  const before = input
  input.value = 'B1-new'

  // 重命名期间父面板更新（例如 SSE 刷新）：不能把输入框重建掉。
  tree.update({ selected: ['m2'] })
  const stillThere = byClass(tree.element, 'bio-ui-tree-rename')[0]
  assert.equal(stillThere, before, '重命名期间 update 不重绘输入框')
  assert.equal(stub(stillThere).value, 'B1-new', '输入内容还在')

  input.dispatch('keydown', { key: 'Enter' })
  assert.equal(byClass(tree.element, 'bio-ui-tree-rename').length, 0, '回车提交结束重命名')
  assert.equal(item(doc, 'm2').getAttribute('aria-selected'), 'true', '挂起的 update 已应用')
  tree.destroy()
})

test('Tree（B2）：10k 节点只渲染可见窗口，滚动与 focus(id) 定位正确', () => {
  const doc = makeDoc()
  const children: TreeNode[] = Array.from({ length: 10_000 }, (_value, index) => ({
    id: `n${index}`,
    label: `节点 ${index}`,
  }))
  const tree = Tree(
    {
      nodes: [{ id: 'root', label: '全部', children }],
      ariaLabel: '大模型树',
      defaultExpanded: ['root'],
      virtualize: true,
      rowHeight: 20,
      overscan: 2,
      fallbackViewportHeight: 200,
    },
    options(doc),
  )
  mount(doc, tree)
  const element = stub(tree.element)
  assert.ok(tree.element.classList.contains('bio-ui-tree--virtual'))

  const rendered = byClass(tree.element, 'bio-ui-tree-item')
  assert.ok(rendered.length > 0 && rendered.length <= 16, `初始窗口行数 ${rendered.length}`)
  assert.equal(rendered[0]?.dataset.treeId, 'root')
  assert.equal(rendered[1]?.getAttribute('aria-level'), '2', '拍平后仍用 aria-level 表达层级')

  element.scrollTop = 10_000 * 20
  element.dispatch('scroll')
  const tail = byClass(tree.element, 'bio-ui-tree-item')
  assert.equal(tail.at(-1)?.dataset.treeId, 'n9999', '滚到底时最后一行在 DOM 里')
  assert.ok(tail.length <= 16, `滚动后仍只保留窗口行，实际 ${tail.length}`)

  tree.focus('n5000')
  // root 占第 0 行，n5000 是第 5001 行。
  assert.equal(element.scrollTop, 5001 * 20, 'focus 不在窗口内的节点时先滚过去')
  assert.equal(stub(doc.activeElement).dataset.treeId, 'n5000')
  assert.equal(
    byClass(tree.element, 'bio-ui-tree-item').filter((row) => row.tabIndex === 0).length,
    1,
    '虚拟窗口里也只有一个 roving tab stop',
  )

  const listenerCount = element.listenerCount('scroll')
  assert.equal(listenerCount, 1)
  tree.destroy()
  assert.equal(element.listenerCount('scroll'), 0, 'destroy 解绑 scroll')
})
