/**
 * P7.7：模型树默认全部折叠 + 标题行「全部展开 / 全部折叠」+ 外部选择自动展开。
 *
 * 这组用例钉的是**状态语义**（决策点），不是像素：
 *  - 默认：所有组（含动态施工阶段、将来新增的组）都折叠，只留组头 + 计数；
 *  - 全局模式：expandAll / collapseAll 清空单组覆盖，对所有当前组生效；
 *  - 单组开关优先于全局模式，但「全部」会清掉单组覆盖（全局优先）；
 *  - 外部选择落在折叠组 → 一次性自动展开；不写用户手动状态、不改 allMode，
 *    同一个选择重绘不会反复弹开；
 *  - 按钮只改面板 ui：不写文档、不进撤销、不发 document-changed。
 */
import assert from 'node:assert/strict'
import { test } from 'node:test'

import { t } from '../i18n.js'
import {
  MODEL_TREE_STYLES,
  createModelTreePanel,
  isCollapsedByDefault,
} from '../model-tree.js'
import { createWorkbenchStore } from '../store.js'
import { collectElements, createStubDocument } from './dom-stub.js'
import { sampleDocument, sampleDocumentWithStages } from './fixtures.js'

/** 挂载模型树；视口给足高度，让"全部展开"后的行都进 DOM（验状态，不验虚拟窗口）。 */
function mountTree(store) {
  const stub = createStubDocument({ clientHeight: 2000 })
  const container = stub.createElement('div')
  const unmount = createModelTreePanel(store).mount(container, { workspaceId: null, flash() {} })
  return { container, unmount }
}

const findAll = (container, predicate) => collectElements(container, predicate)
const find = (container, predicate) => findAll(container, predicate)[0]
const actionOf = (container, action) => find(container, (e) => e.dataset.action === action)
const headerOf = (container, key) =>
  find(container, (e) => e.dataset.groupHeader === key)
const headers = (container) =>
  findAll(container, (e) => e.dataset.groupHeader !== undefined)
const itemRows = (container) =>
  findAll(container, (e) => e.dataset.itemKind !== undefined)
const click = (element) => {
  assert.ok(element, '要点击的元素应存在')
  element.dispatch('click')
}
const arrowOf = (header) => header.children[0].textContent

test('模型树：isCollapsedByDefault 对所有组（含动态施工阶段 / 将来新增组）返回 true', () => {
  const document = sampleDocumentWithStages()
  assert.equal(isCollapsedByDefault({ key: 'members', count: 4 }), true)
  assert.equal(isCollapsedByDefault({ key: 'materials', count: 2 }), true)
  assert.equal(isCollapsedByDefault({ key: 'stages', count: 3 }), true, '有阶段也折叠')
  assert.equal(isCollapsedByDefault({ key: 'future-group', count: 9 }), true)
  assert.equal(isCollapsedByDefault(null), true, '缺组信息时也不抛异常')
  assert.equal(isCollapsedByDefault(undefined), true)
  assert.ok(document.members.length > 0)
})

test('模型树：首次打开只显示组头行（全部折叠，含施工阶段）', () => {
  const store = createWorkbenchStore()
  store.setDocument(sampleDocumentWithStages())
  const { container, unmount } = mountTree(store)

  const groupHeaders = headers(container)
  assert.equal(groupHeaders.length, 19, '十九个组头都在扁平数组里（P7.8 截面拆三组 + P4-A 索截面 / 索构件两组）')
  assert.equal(itemRows(container).length, 0, '没有子行（10 个组头行 + 计数的语义）')
  assert.equal(
    find(container, (e) => e.className === 'bio-tree-row bio-tree-child-header'),
    undefined,
    '折叠时不出现荷载子标题',
  )
  assert.equal(actionOf(container, 'show-more'), undefined, '折叠时不出现「显示更多」')
  for (const header of groupHeaders) {
    assert.equal(arrowOf(header), '+', `${header.dataset.groupHeader} 默认折叠`)
  }
  // 折叠不影响计数：施工阶段标题仍写「3 个阶段」。
  assert.match(headerOf(container, 'stages').textContent, /3 个阶段/)
  assert.match(headerOf(container, 'members').textContent, /4/)
  unmount()
})

test('模型树：标题行右侧是 + / − 两个符号按钮（aria + title 说明全部展开/折叠）', () => {
  const store = createWorkbenchStore()
  store.setDocument(sampleDocument())
  const { container, unmount } = mountTree(store)

  const heading = find(container, (e) => e.className === 'bio-model-tree-heading')
  assert.ok(heading, '标题行应存在')
  // 标题行 flex 两端布局（左标题、右按钮组）由注入 CSS 保证，不写内联样式。
  assert.match(MODEL_TREE_STYLES, /\.bio-model-tree-heading \{[^}]*display: flex;/)
  assert.match(MODEL_TREE_STYLES, /\.bio-model-tree-heading \{[^}]*justify-content: space-between;/)
  assert.equal(heading.style.cssText, '', '标题行不写内联样式')

  const expand = actionOf(container, 'expand-all')
  const collapse = actionOf(container, 'collapse-all')
  assert.ok(expand, '应有「全部展开」按钮')
  assert.ok(collapse, '应有「全部折叠」按钮')
  assert.equal(expand.tagName, 'BUTTON')
  assert.equal(expand.type, 'button')
  assert.equal(expand.textContent, '+')
  assert.equal(collapse.textContent, '−')
  assert.equal(expand.getAttribute('aria-label'), t('workbench.tree.expand-all-title'))
  assert.equal(collapse.getAttribute('aria-label'), t('workbench.tree.collapse-all-title'))
  assert.equal(expand.title, t('workbench.tree.expand-all-title'))
  assert.equal(collapse.title, t('workbench.tree.collapse-all-title'))
  assert.equal(expand.disabled, false)
  assert.equal(collapse.disabled, false)
  assert.equal(expand.style.cssText, '', '按钮不用内联样式（走 MODEL_TREE_STYLES）')
  unmount()
})

test('模型树：空树（没有分组）时两个按钮 disabled，并说明原因', () => {
  const store = createWorkbenchStore()
  const { container, unmount } = mountTree(store)

  const expand = actionOf(container, 'expand-all')
  const collapse = actionOf(container, 'collapse-all')
  assert.ok(expand, '空树也保留入口（不隐藏）')
  assert.ok(collapse)
  assert.equal(expand.disabled, true)
  assert.equal(collapse.disabled, true)
  assert.equal(expand.title, t('workbench.tree.actions-empty'), 'title 说明为什么不可用')
  assert.equal(expand.getAttribute('aria-label'), t('workbench.tree.actions-empty'))
  assert.doesNotThrow(() => click(expand), 'disabled 按钮点击不应抛异常')
  unmount()
})

test('模型树：点「全部展开」所有组行出现、计数不变；点「全部折叠」回到组头', () => {
  const store = createWorkbenchStore()
  store.setDocument(sampleDocumentWithStages())
  const { container, unmount } = mountTree(store)

  // 只比箭头之后的文字（箭头本身会从 '+' 变 '−'，计数徽标不应变）。
  const before = headers(container).map((header) => [
    header.dataset.groupHeader,
    header.textContent.slice(1),
  ])
  click(actionOf(container, 'expand-all'))

  const expandedHeaders = headers(container)
  assert.equal(expandedHeaders.length, before.length, '组头数不变')
  for (const header of expandedHeaders) {
    assert.equal(arrowOf(header), '−', `${header.dataset.groupHeader} 展开`)
  }
  assert.deepEqual(
    expandedHeaders.map((header) => [header.dataset.groupHeader, header.textContent.slice(1)]),
    before,
    '计数徽标不变',
  )
  assert.ok(itemRows(container).length > 0, '出现子行')
  assert.equal(
    findAll(
      container,
      (e) => e.dataset.itemKind === 'member' && e.dataset.itemId !== undefined,
    ).length,
    4,
    '4 根框架成员行',
  )
  assert.equal(
    findAll(container, (e) => e.dataset.itemKind === 'stage').length,
    3,
    '动态施工阶段的 3 行也展开（不靠逐组写死 key）',
  )

  click(actionOf(container, 'collapse-all'))
  assert.equal(itemRows(container).length, 0, '全部折叠后只剩组头')
  assert.equal(headers(container).length, before.length)
  for (const header of headers(container)) {
    assert.equal(arrowOf(header), '+')
  }
  assert.match(headerOf(container, 'stages').textContent, /3 个阶段/)
  unmount()
})

test('模型树：单组手动开关优先于全局模式，「全部」清空单组覆盖', () => {
  const store = createWorkbenchStore()
  store.setDocument(sampleDocument())
  const { container, unmount } = mountTree(store)

  // 全部展开后手动折一个组：只有这一组收起，其它仍展开。
  click(actionOf(container, 'expand-all'))
  click(headerOf(container, 'nodes'))
  assert.equal(arrowOf(headerOf(container, 'nodes')), '+', '手动折叠生效（优先于 allMode=expanded）')
  assert.equal(arrowOf(headerOf(container, 'members')), '−', '其它组不受影响')
  assert.equal(
    findAll(container, (e) => e.dataset.itemKind === 'node').length,
    0,
    '节点行收起',
  )

  // 「全部展开」清空单组覆盖 → 刚被折的组也重新展开。
  click(actionOf(container, 'expand-all'))
  assert.equal(arrowOf(headerOf(container, 'nodes')), '−', '全局展开清掉单组覆盖')

  // 全部折叠后手动展开一个组 → 只有这一组展开。
  click(actionOf(container, 'collapse-all'))
  click(headerOf(container, 'members'))
  assert.equal(arrowOf(headerOf(container, 'members')), '−')
  assert.equal(arrowOf(headerOf(container, 'nodes')), '+')
  assert.ok(itemRows(container).length > 0)

  // 再点「全部折叠」：全局优先，刚手动展开的组也收起。
  click(actionOf(container, 'collapse-all'))
  assert.equal(itemRows(container).length, 0, '全局优先：单组手动展开被清掉')
  assert.equal(arrowOf(headerOf(container, 'members')), '+')
  unmount()
})

test('模型树：外部选择落在折叠组时自动展开，且不改用户手动状态 / allMode', () => {
  const store = createWorkbenchStore()
  store.setDocument(sampleDocument())
  const { container, unmount } = mountTree(store)

  // 全部折叠 → 视口选中构件 #3（框架）：members 组自动展开，其它组仍折叠。
  store.select({ kind: 'member', id: 3 })
  assert.equal(arrowOf(headerOf(container, 'members')), '−', '选中对象所在组自动展开')
  assert.equal(arrowOf(headerOf(container, 'nodes')), '+', '其它组保持折叠')
  const selected = find(
    container,
    (e) => e.dataset.itemKind === 'member' && e.dataset.itemId === '3',
  )
  assert.ok(selected, '目标行可见')
  assert.match(selected.className, /is-selected/, '选中高亮保留')
  assert.equal(selected.style.cssText, '', '高亮不靠内联样式')

  // 自动展开不是"用户手动展开"：点组头仍能把它折回去。
  click(headerOf(container, 'members'))
  assert.equal(arrowOf(headerOf(container, 'members')), '+', '手动折叠不被自动展开压住')

  // 同一个选择重复触发（例如无关重绘）不会又弹开。
  store.select({ kind: 'member', id: 3 })
  assert.equal(arrowOf(headerOf(container, 'members')), '+', '同一选择不重复自动展开')

  // 选择换到另一个对象 → 一次性自动展开再次生效。
  store.select({ kind: 'member', id: 2 })
  assert.equal(arrowOf(headerOf(container, 'members')), '−')

  // 「全部折叠」不被自动展开挡住（autoExpanded 不写 allMode）。
  click(actionOf(container, 'collapse-all'))
  assert.equal(itemRows(container).length, 0, '全局折叠后只剩组头')
  unmount()
})

test('模型树：面 / 体块选择自动展开各自的分组（构件按 kind 落组）', () => {
  const store = createWorkbenchStore()
  store.setDocument(
    sampleDocument({
      members: [
        {
          id: 9,
          kind: 'surface',
          corners: [
            [0, 0, 0],
            [4, 0, 0],
            [4, 0, 4],
            [0, 0, 4],
          ],
          points: [
            [0, 0, 0],
            [4, 0, 4],
          ],
        },
        {
          id: 10,
          kind: 'solid',
          vertices: [
            [0, 0, 0],
            [1, 0, 0],
            [1, 1, 0],
            [0, 1, 0],
            [0, 0, 1],
            [1, 0, 1],
            [1, 1, 1],
            [0, 1, 1],
          ],
        },
      ],
    }),
  )
  const { container, unmount } = mountTree(store)

  store.select({ kind: 'member', id: 9 })
  assert.equal(arrowOf(headerOf(container, 'slabs')), '−', '面构件 → 面组展开')
  assert.equal(arrowOf(headerOf(container, 'members')), '+', '框架组不动')
  assert.equal(arrowOf(headerOf(container, 'solids')), '+')

  // 先回到全部折叠（一次性的自动展开不跨过用户的全局操作）。
  click(actionOf(container, 'collapse-all'))
  store.select({ kind: 'member', id: 10 })
  assert.equal(arrowOf(headerOf(container, 'solids')), '−', '体块 → 体块组展开')
  assert.equal(arrowOf(headerOf(container, 'slabs')), '+', '上一组保持折叠')
  unmount()
})

/* ── P336：材料组并回树 body；组头 +/− 符号与键盘 ─────────────────── */

test('P336：材料组在同一个树 body 里（第 1 组），不是置顶的独立表头块', () => {
  const store = createWorkbenchStore()
  store.setDocument(sampleDocument())
  const { container, unmount } = mountTree(store)

  const materialHeader = headerOf(container, 'materials')
  assert.ok(materialHeader, '材料组头仍在 DOM 里')
  assert.equal(headers(container)[0].dataset.groupHeader, 'materials', '材料是扁平数组里的第 1 组')

  // 组头必须挂在 .bio-tree-scroll（树 body）里；页面上不再有独立的 definitions 块。
  let node = materialHeader.parentNode
  let inScroll = false
  while (node !== null && node !== undefined) {
    if (String(node.className ?? '').split(/\s+/).includes('bio-tree-scroll')) inScroll = true
    node = node.parentNode
  }
  assert.equal(inScroll, true, '材料组头在 .bio-tree-scroll 内')
  assert.equal(find(container, (e) => String(e.className).includes('bio-tree-definitions')), undefined)
  assert.equal(find(container, (e) => e.tagName === 'THEAD'), undefined, '模型树没有表头')
  unmount()
})

test('P336：组头只用 +/− 符号（无“展开/折叠”文字），带 role/tabindex/aria-expanded，Enter/Space 可切换', () => {
  const store = createWorkbenchStore()
  store.setDocument(sampleDocument())
  const { container, unmount } = mountTree(store)

  const header = headerOf(container, 'members')
  assert.equal(arrowOf(header), '+', '折叠态是 +')
  assert.equal(header.getAttribute('role'), 'button')
  assert.equal(header.getAttribute('tabindex'), '0')
  assert.equal(header.getAttribute('aria-expanded'), 'false')
  assert.doesNotMatch(header.textContent, /展开|折叠/, '组头不出现展开/折叠文字')

  header.dispatch('keydown', { key: 'Enter' })
  const expanded = headerOf(container, 'members')
  assert.equal(arrowOf(expanded), '−', 'Enter 展开后是 −')
  assert.equal(expanded.getAttribute('aria-expanded'), 'true')

  expanded.dispatch('keydown', { key: ' ' })
  const collapsed = headerOf(container, 'members')
  assert.equal(arrowOf(collapsed), '+', 'Space 折叠回 +')
  assert.equal(collapsed.getAttribute('aria-expanded'), 'false')

  // 组头只有展开/折叠语义：键盘切换不能顺带选中构件（选择回调不触发）。
  assert.equal(itemRows(container).length, 0, '折叠后没有条目行')
  unmount()
})

test('模型树：展开后的构件行带 role/tabindex，支持 Enter 选中；选择 support 时展开支座组', () => {
  const store = createWorkbenchStore()
  store.setDocument(sampleDocument())
  const { container, unmount } = mountTree(store)

  headerOf(container, 'members').dispatch('keydown', { key: 'Enter' })
  const rows = itemRows(container)
  assert.ok(rows.length > 0)
  const firstMember = rows[0]
  assert.equal(firstMember.getAttribute('role'), 'button')
  assert.equal(firstMember.getAttribute('tabindex'), '0')
  firstMember.dispatch('keydown', { key: 'Enter' })
  assert.equal(store.state.selection?.kind, 'member')
  assert.equal(store.state.selection?.id, Number(firstMember.dataset.itemId))

  store.select({ kind: 'support', id: 21 })
  assert.equal(arrowOf(headerOf(container, 'supports')), '−')
  unmount()
})
