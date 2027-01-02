/**
 * 工况树 + 状态表的单元测试。
 *
 * 钉住的决策点：
 *
 *  1. **状态徽标映射**：`finished` 绿「已完成」、`not-run` 灰「未运行」、
 *     `could-not-start` 黄「无法启动」、`not-finished` 红「未完成」；
 *     tooltip 用 `problems[name].message`（用户要看到"为什么起不来"）；
 *  2. **依赖边**：`continuesFrom` / `modalCase` / `referenceCase` 各渲染成一行，
 *     缺失的前置显式标「不存在」（不静默丢弃）；
 *  3. **组合不进入工况树**（P334）：组合是分析之后的处理对象，由定义页与结果
 *     筛选消费；树只画工况之间的依赖；
 *  4. **点击工况节点 → 打开工况对话框**；
 *  5. **行内动作（P313）**：「运行此工况 / 删除结果」合并为同一按钮常显最右；
 *     删工况不再从树行入口。
 */

import assert from 'node:assert/strict'
import { afterEach, test } from 'node:test'

import { t } from '../i18n.js'

import {
  CASE_STATUS_BADGES,
  RUN_CASE_EVENT,
  buildCaseTree,
  caseDependencies,
  createCaseTreePanel,
  statusBadge,
} from '../case-tree.js'
import { createWorkbenchStore } from '../store.js'
import { createStubDocument, findByClass, findByTag } from './dom-stub.js'
import { v4Document, v4Run } from './fixtures.js'

/* ─────────────────────────── 替身 ─────────────────────────── */

function createSource(document, run, overrides = {}) {
  const calls = { saveCase: [], saveCombination: [], deleteCaseResult: [], reload: 0 }
  return {
    calls,
    document: () => document,
    result: () => run,
    stale: false,
    async reload() {
      calls.reload += 1
    },
    async saveCase(payload) {
      calls.saveCase.push(payload)
      return overrides.saveCase?.(payload) ?? { ok: true, action: payload.action, caseName: payload.caseName }
    },
    async saveCombination(payload) {
      calls.saveCombination.push(payload)
      return (
        overrides.saveCombination?.(payload) ?? {
          ok: true,
          action: payload.action,
          combinationName: payload.combinationName,
        }
      )
    },
    async deleteCaseResult(caseName) {
      calls.deleteCaseResult.push(caseName)
      return overrides.deleteCaseResult?.(caseName) ?? { ok: true, action: 'remove', caseNames: [caseName] }
    },
  }
}

function makeApi() {
  const opened = []
  const notifications = []
  const statuses = []
  const api = {
    openDialog(options) {
      const root = createStubDocument().createElement('div')
      const body = root.ownerDocument.createElement('div')
      const footer = root.ownerDocument.createElement('footer')
      root.append(body, footer)
      let closed = false
      const handle = {
        root,
        body,
        footer,
        setTitleSuffix() {},
        close() {
          closed = true
        },
      }
      opened.push({ options, handle, root, body, footer, isClosed: () => closed })
      return handle
    },
    // P155：确认走宿主消息对话框（api.ui.confirm），不再用浏览器原生 confirm。
    ui: { confirm: async () => true },
    notify: (message, kind) => notifications.push({ message, kind }),
    setStatus: (text) => statuses.push(text),
  }
  return { api, opened, notifications, statuses }
}

/**
 * 一份带工况依赖的文档：反应谱工况以模态工况为前置。
 *
 * 组合已从树中移除（P334），依赖测试改用真正的工况→工况边，不再依赖
 * `loadCombinations.factors`。
 */
function documentWithSpectrum() {
  const document = v4Document()
  document.loadCases.push({
    name: '反应谱',
    type: 'response-spectrum',
    loads: [],
    spec: { type: 'response-spectrum', modalCase: '模态' },
  })
  return document
}

async function mountTree({ document = v4Document(), run = v4Run(), source } = {}) {
  const store = createWorkbenchStore()
  const fakeSource = source ?? createSource(document, run)
  store.connect(fakeSource)
  const { api, opened, notifications, statuses } = makeApi()
  store.setApi(api)
  const tree = createCaseTreePanel(store)
  const stubDocument = createStubDocument()
  const container = stubDocument.createElement('div')
  const unmount = tree.mount(container, { workspaceId: null, flash() {} })
  return { container, unmount, store, source: fakeSource, opened, notifications, statuses }
}

function nodeRow(container, name) {
  const rows = findByClass(container, 'bio-case-node').filter(
    (row) => row.dataset.caseName === name,
  )
  assert.equal(rows.length, 1, `期望恰好一个工况树节点 ${name}`)
  return rows[0]
}

function flush() {
  return new Promise((resolve) => setTimeout(resolve, 0))
}

afterEach(() => {
  delete globalThis.window
})

/* ─────────────────────────── 纯函数 ─────────────────────────── */

test('状态徽标：四态映射到固定文案/语义 token（finished 绿、not-run 灰、could-not-start 黄、not-finished 红）', () => {
  assert.deepEqual(CASE_STATUS_BADGES.finished, { label: t('workbench.case-tree.status.finished'), color: 'var(--bio-ok)' })
  assert.deepEqual(CASE_STATUS_BADGES['not-run'], { label: t('workbench.case-tree.status.not-run'), color: 'var(--bio-muted)' })
  assert.deepEqual(CASE_STATUS_BADGES['could-not-start'], {
    label: t('workbench.case-tree.status.could-not-start'),
    color: 'var(--bio-warn)',
  })
  assert.deepEqual(CASE_STATUS_BADGES['not-finished'], { label: t('workbench.incomplete'), color: 'var(--bio-error)' })

  assert.equal(statusBadge('finished').label, t('workbench.case-tree.status.finished'))
  assert.match(statusBadge('not-run').title, /未运行/)
  const blocked = statusBadge('could-not-start', '前置 恒载 未完成')
  assert.equal(blocked.label, t('workbench.case-tree.status.could-not-start'))
  assert.equal(blocked.title, '前置 恒载 未完成', 'tooltip 用 problems[name].message')
})

test('依赖边：continuesFrom / modalCase / referenceCase 都读出来', () => {
  assert.deepEqual(
    caseDependencies({
      name: 'B',
      type: 'nonlinear-static',
      continuesFrom: 'A',
      spec: { type: 'nonlinear-static' },
    }),
    [{ name: 'A', reason: 'continuesFrom' }],
  )
  assert.deepEqual(
    caseDependencies({
      name: '谱',
      type: 'response-spectrum',
      spec: { type: 'response-spectrum', modalCase: t('workbench.case.type.modal') },
    }),
    [{ name: t('workbench.case.type.modal'), reason: 'modalCase' }],
  )
  assert.deepEqual(
    caseDependencies({
      name: t('workbench.case.type.buckling'),
      type: 'buckling',
      spec: { type: 'buckling', referenceCase: t('workbench.dead') },
    }),
    [{ name: t('workbench.dead'), reason: 'referenceCase' }],
  )
  // 畸形 spec 不抛、也不编造边。
  assert.deepEqual(caseDependencies({ name: 'X', type: 'modal', spec: null }), [])
  assert.deepEqual(caseDependencies(null), [])
})

test('buildCaseTree：状态表 + 问题表 → 节点状态与 tooltip；组合不进入树', () => {
  const tree = buildCaseTree({ document: v4Document(), run: v4Run(), stale: false })
  assert.equal(tree.nodes.length, 3, '只有三条工况，组合不再是树节点')
  const byName = new Map(tree.nodes.map((node) => [node.name, node]))
  assert.equal(byName.get(t('workbench.dead')).status, 'finished')
  assert.equal(byName.get(t('workbench.case.type.modal')).status, 'could-not-start')
  assert.match(byName.get(t('workbench.case.type.modal')).badge.title, /前置没有完成/)
  assert.equal(byName.has(t('workbench.fundamental')), false, '组合不在工况树里')
  assert.equal(
    tree.nodes.some((node) => node.kind === 'combination'),
    false,
    '没有任何组合节点',
  )

  assert.match(tree.summary, /3 条工况/)
  assert.match(tree.summary, /已完成 2/)
  assert.doesNotMatch(tree.summary, /组合/, '摘要不再统计组合')
  assert.equal(tree.counts.total, 3)
})

test('buildCaseTree：工况之间的依赖仍然画出来（反应谱 ← 模态）', () => {
  const tree = buildCaseTree({ document: documentWithSpectrum(), run: v4Run(), stale: false })
  const spectrum = tree.nodes.find((node) => node.name === '反应谱')
  assert.deepEqual(
    spectrum.dependencies.map((dependency) => dependency.name),
    ['模态'],
  )
  assert.equal(spectrum.dependencies[0].reasonLabel, t('workbench.case-tree.dep.modalCase'))
})

test('buildCaseTree：stale 结果不参与状态判断（不显示旧结论）', () => {
  const tree = buildCaseTree({ document: v4Document(), run: v4Run(), stale: true })
  const byName = new Map(tree.nodes.map((node) => [node.name, node]))
  assert.equal(byName.get(t('workbench.dead')).status, 'not-run')
})

/* ─────────────────────────── 面板渲染 / 交互 ─────────────────────────── */

test('面板：初态全折叠，节点本身（名称/类型/状态徽标）仍可见；组合不出现', async () => {
  const { container, unmount } = await mountTree()
  const finished = nodeRow(container, t('workbench.dead'))
  assert.match(finished.textContent, /恒载/)
  assert.match(finished.textContent, /线性静力/)
  assert.match(finished.textContent, /已完成/)

  assert.equal(
    findByClass(container, 'bio-case-node-combination').length,
    0,
    '工况树不渲染组合节点',
  )
  assert.equal(findByClass(container, 'bio-combination-delete').length, 0, '没有删除组合按钮')

  assert.equal(
    findByClass(container, 'bio-case-dependency').length,
    0,
    '初态所有节点的依赖行都应折叠（不渲染）',
  )
  // v4 夹具的三条工况都没有前置：没有任何展开箭头。
  const toggles = findByClass(container, 'bio-case-toggle').filter(
    (element) => element.dataset.action === 'toggle',
  )
  assert.deepEqual(toggles, [])
  unmount()
})

test('面板：P313 不再渲染标题 / 统计说明 / 右键操作说明', async () => {
  const { container } = await mountTree()
  assert.equal(container.textContent.includes(t('workbench.case-tree.footer')), false, '没有右键操作说明')
  assert.equal(findByClass(container, 'bio-case-summary').length, 0, '没有统计说明')
  assert.equal(findByClass(container, 'bio-case-summary-status').length, 0, '没有脚注说明')
})

test('面板：点箭头只展开该工况的依赖行，且不会打开对话框', async () => {
  const document = documentWithSpectrum()
  const { container, opened, unmount } = await mountTree({ document })
  const toggle = findByClass(container, 'bio-case-toggle').find(
    (element) => element.dataset.action === 'toggle' && element.dataset.caseName === '反应谱',
  )
  assert.ok(toggle !== undefined)
  toggle.dispatch('click')

  const dependencies = findByClass(container, 'bio-case-dependency').map((row) => row.textContent)
  assert.equal(dependencies.length, 1, '只展开被点的那一条工况的依赖')
  assert.ok(
    dependencies.some((text) => /模态工况/.test(text) && /模态/.test(text)),
    `依赖行应包含「模态工况：模态」，实际：${dependencies.join(' | ')}`,
  )
  assert.equal(opened.length, 0, '点箭头是界面动作，不该打开编辑对话框')

  // 再点一次收起：箭头回到 ▸、依赖行消失。
  findByClass(container, 'bio-case-toggle')
    .find((element) => element.dataset.action === 'toggle' && element.dataset.caseName === '反应谱')
    .dispatch('click')
  assert.equal(findByClass(container, 'bio-case-dependency').length, 0)
  unmount()
})

test('面板：选中工况不自动展开（折叠只在用户点箭头时改变）', async () => {
  const { container, store, unmount } = await mountTree({ document: documentWithSpectrum() })
  store.selectCase('反应谱')
  assert.equal(findByClass(container, 'bio-case-dependency').length, 0)
  assert.equal(
    findByClass(container, 'bio-case-toggle').find(
      (element) => element.dataset.caseName === '反应谱',
    ).textContent,
    '▸',
  )
  unmount()
})

test('面板：同一文档的快照刷新保留展开状态；换文档（guid 变）回到全折叠', async () => {
  let current = documentWithSpectrum()
  const source = createSource(current, v4Run())
  source.document = () => current
  const { container, store, unmount } = await mountTree({ source })

  const toggleOf = (name) =>
    findByClass(container, 'bio-case-toggle').find(
      (element) => element.dataset.action === 'toggle' && element.dataset.caseName === name,
    )

  toggleOf('反应谱').dispatch('click')
  assert.equal(findByClass(container, 'bio-case-dependency').length, 1)

  // 同 guid 的新快照（document-changed / refresh 的典型形态）：保留用户展开。
  current = documentWithSpectrum()
  store.refresh()
  store.repaint()
  assert.equal(
    findByClass(container, 'bio-case-dependency').length,
    1,
    '同一份文档刷新快照不该自动折叠',
  )
  assert.equal(toggleOf('反应谱').textContent, '▾')

  // 换文档（guid 变）：展开状态属于旧文档，必须重置为全折叠。
  current = documentWithSpectrum()
  current.guid = 'other-guid'
  store.refresh()
  store.repaint()
  assert.equal(findByClass(container, 'bio-case-dependency').length, 0)
  assert.equal(toggleOf('反应谱').textContent, '▸')
  unmount()
})

test('面板：重新打开/导入文档（bio:document-opened）即使 guid 不变也回到全折叠', async () => {
  const listeners = new Map()
  const windowStub = {
    addEventListener(type, handler) {
      const list = listeners.get(type) ?? []
      list.push(handler)
      listeners.set(type, list)
    },
    removeEventListener(type, handler) {
      listeners.set(type, (listeners.get(type) ?? []).filter((item) => item !== handler))
    },
    dispatchEvent(event) {
      for (const handler of [...(listeners.get(event.type) ?? [])]) handler(event)
      return true
    },
  }
  globalThis.window = windowStub
  const { container, unmount } = await mountTree({ document: documentWithSpectrum() })
  findByClass(container, 'bio-case-toggle')
    .find((element) => element.dataset.action === 'toggle')
    .dispatch('click')
  assert.equal(findByClass(container, 'bio-case-dependency').length, 1)

  // guid 仍相同：只有"用户重开/导入文档"这个动作能把展开折回去。
  windowStub.dispatchEvent({ type: 'bio:document-opened', detail: { guid: 'v4-test-guid' } })
  assert.equal(findByClass(container, 'bio-case-dependency').length, 0)
  assert.equal(
    findByClass(container, 'bio-case-toggle').find((element) => element.dataset.action === 'toggle')
      .textContent,
    '▸',
  )

  // store 自己也为 `bio:document-opened` 挂着监听（文档替换/锁定同步），所以只能
  // 断言"本面板那一条被解绑"，不能要求整个事件空了。
  const beforeUnmount = (listeners.get('bio:document-opened') ?? []).length
  unmount()
  assert.equal(
    (listeners.get('bio:document-opened') ?? []).length,
    beforeUnmount - 1,
    '卸载后解绑本面板的 opened 监听',
  )
})

test('面板：点击工况节点打开工况对话框', async () => {
  const { container, opened } = await mountTree()
  nodeRow(container, t('workbench.dead')).dispatch('click')
  assert.equal(opened.length, 1)
  assert.equal(opened[0].options.title, t('workbench.case.dialog.title'))
})

test('面板：动作按钮常显在工况名同行最右；有结果的工况给「删除结果」', async () => {
  const { container, source } = await mountTree()
  // P313：不再需要右键展开动作行。
  assert.equal(findByClass(container, 'bio-case-menu').length, 0, '不应再有折叠动作行')
  const row = nodeRow(container, t('workbench.dead'))
  const buttons = findByClass(row, 'bio-case-action')
  assert.equal(buttons.length, 1, '一行只放当前唯一有意义的动作')
  assert.match(buttons[0].className, /bio-case-delete-result/)
  // icon-only：没有可见文字，动作名在 aria-label；悬停提示仍是原来的 hint。
  assert.equal(buttons[0].textContent, '')
  assert.equal(buttons[0].getAttribute('aria-label'), t('workbench.case-tree.delete-result'))
  assert.equal(findByTag(buttons[0], 'svg').length, 1, '按钮里必须有一个 SVG 图标')
  assert.equal(buttons[0].title, t('workbench.case-tree.delete-result-hint'))
  buttons[0].dispatch('click')
  await flush()
  assert.deepEqual(source.calls.deleteCaseResult, [t('workbench.dead')])
  assert.ok(source.calls.reload >= 1)
})

test('面板：没有结果的工况给「运行此工况」；不再有「删除工况」按钮', async () => {
  const { container } = await mountTree()
  const row = nodeRow(container, t('workbench.case.type.modal'))
  const buttons = findByClass(row, 'bio-case-action')
  assert.equal(buttons.length, 1)
  assert.match(buttons[0].className, /bio-case-run/)
  assert.equal(buttons[0].textContent, '')
  assert.equal(buttons[0].getAttribute('aria-label'), t('workbench.case-tree.run'))
  assert.equal(findByTag(buttons[0], 'svg').length, 1)
  assert.equal(buttons[0].title, t('workbench.case-tree.run-hint'))
  // 删工况不再从树行入口（仍可在工况对话框里删）。全树不应出现这类按钮。
  assert.equal(findByClass(container, 'bio-case-delete').length, 0)
})

test('面板：运行中的工况禁用图标按钮，aria-label 随状态切换、点击不派发', async () => {
  const run = v4Run()
  run.result.statuses[t('workbench.case.type.modal')] = 'running'
  const { container, notifications } = await mountTree({ run })
  const row = nodeRow(container, t('workbench.case.type.modal'))
  const button = findByClass(row, 'bio-case-run')[0]
  assert.ok(button, '运行按钮仍在，只是禁用')
  assert.equal(button.disabled, true)
  assert.match(button.style.cssText, /opacity:\.5/, '禁用态样式不变')
  assert.equal(button.textContent, '')
  assert.equal(button.getAttribute('aria-label'), t('workbench.case-tree.running'))
  assert.equal(findByTag(button, 'svg').length, 1)
  button.dispatch('click')
  await flush()
  assert.deepEqual(notifications, [], '禁用时点击不派发、也不弹“没有处理方”')
})

test('面板：行内「运行此工况」派发 bio:struct-run-case（由分析命令接管 busy 闸门）', async () => {
  const dispatched = []
  globalThis.window = {
    dispatchEvent(event) {
      dispatched.push(event)
      // 模拟 analysis-commands 的监听方：标记已接管。
      event.detail.handled = true
      return true
    },
    addEventListener() {},
    removeEventListener() {},
  }
  const { container, notifications } = await mountTree()
  const row = nodeRow(container, t('workbench.case.type.modal'))
  findByClass(row, 'bio-case-run')[0].dispatch('click')

  // store 自己也会通过 window 广播施工阶段幽灵集合（另一条平台事件），
  // 所以按类型挑出本次关心的那一条，而不是断言"总共只有一个事件"。
  const runEvents = dispatched.filter((event) => event.type === RUN_CASE_EVENT)
  assert.equal(runEvents.length, 1)
  assert.equal(runEvents[0].detail.caseName, t('workbench.case.type.modal'))
  assert.equal(runEvents[0].detail.handled, true)
  assert.deepEqual(notifications, [], '有人接管时不该报"没有处理方"')
})

test('面板：组合从工况树移除，没有组合节点/删除组合按钮', async () => {
  const { container } = await mountTree()
  assert.equal(findByClass(container, 'bio-case-node-combination').length, 0)
  assert.equal(findByClass(container, 'bio-combination-delete').length, 0)
  assert.equal(container.textContent.includes(t('workbench.fundamental')), false)
})

test('面板：没有删除结果的宿主接口时显式提示缺端点，不静默失败', async () => {
  const document = v4Document()
  const run = v4Run()
  const source = createSource(document, run)
  delete source.deleteCaseResult
  const { container, notifications } = await mountTree({ document, run, source })
  findByClass(nodeRow(container, t('workbench.dead')), 'bio-case-delete-result')[0].dispatch('click')
  await flush()
  assert.match(notifications[0].message, /deleteCaseResult/)
})
