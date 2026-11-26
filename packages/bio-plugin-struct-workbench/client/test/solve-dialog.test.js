/**
 * P93 求解模态：状态机 / 关闭闸门 / 日志追加 / 重开缓存 / 回退 / 快捷键拦截。
 *
 * 不启浏览器：`api.openDialog` 用与平台同形的假句柄（root/body/footer/close +
 * `onBeforeClose`/`onClose`），文档用 `dom-stub.js`。这样断言的是"求解模态
 * 自己做了什么"，而不是平台对话框实现。
 */

import assert from 'node:assert/strict'
import { test } from 'node:test'

import { createStubDocument, findByClass } from './dom-stub.js'
import {
  SOLVE_LOG_LIMIT,
  SOLVE_STYLES,
  appendSolveLog,
  cancelSolveRecord,
  createSolveRecord,
  createSolveSession,
  failSolveRecord,
  finishSolveRecord,
  formatLogClock,
  hasSolveDialogCache,
  installShortcutGuard,
  isBlockedShortcut,
  openSolveDialog,
  reopenSolveDialog,
  resetSolveDialogForTests,
  solveLogText,
  solveSummary,
  solveSubtitle,
} from '../solve-dialog.js'
import { setLocale } from '../i18n.js'

setLocale('zh-CN')

/** 与平台对话框同形的假宿主：记录 openDialog 选项、可触发关闭。 */
function createDialogHost() {
  const notifications = []
  const openings = []
  let closed = false
  const api = {
    notify(message, kind) {
      notifications.push({ message, kind })
    },
    openDialog(options) {
      const doc = createStubDocument()
      const listeners = new Map()
      doc.addEventListener = (type, handler) => {
        const list = listeners.get(type) ?? []
        list.push(handler)
        listeners.set(type, list)
      }
      doc.removeEventListener = (type, handler) => {
        listeners.set(type, (listeners.get(type) ?? []).filter((item) => item !== handler))
      }
      doc.dispatch = (type, event) => {
        for (const handler of [...(listeners.get(type) ?? [])]) handler(event)
      }
      const root = doc.createElement('div')
      const body = doc.createElement('div')
      const footer = doc.createElement('div')
      const headerClose = doc.createElement('button')
      headerClose.className = 'bio-dialog-close'
      headerClose.title = '关闭'
      root.querySelector = (selector) => (selector === '.bio-dialog-close' ? headerClose : null)
      const handle = {
        root,
        body,
        footer,
        close() {
          if (typeof options.onBeforeClose === 'function' && options.onBeforeClose() === false) {
            return false
          }
          closed = true
          options.onClose?.()
          return true
        },
      }
      openings.push({ options, handle, doc, headerClose })
      return handle
    },
  }
  return {
    api,
    notifications,
    openings,
    isClosed: () => closed,
    last: () => openings.at(-1),
  }
}

function firstRowText(mount) {
  return mount.dom.list.childNodes.map((node) => node.textContent).join('\n')
}

test('状态机：solving → done（无警告绿 / 有警告琥珀）', () => {
  const record = createSolveRecord({ projectName: '门式刚架', caseCount: 3, startedAt: 1000 })
  assert.equal(solveSummary(record).tone, 'info')
  assert.equal(solveSummary(record).phase, 'solving')

  appendSolveLog(record, { level: 'info', scope: 'run', message: '开始求解' })
  finishSolveRecord(record, { elapsedMs: 120, solverId: 'femrs', issues: [] })
  const done = solveSummary(record)
  assert.equal(done.phase, 'done')
  assert.equal(done.tone, 'ok')
  assert.equal(done.showResults, true)
  assert.equal(done.showIssues, false)
  assert.match(done.detail, /120 ms/)

  const warned = createSolveRecord({ projectName: '门式刚架' })
  finishSolveRecord(warned, {
    elapsedMs: 200,
    issues: [{ severity: 'warning', message: '楼板缺特化' }],
  })
  assert.equal(solveSummary(warned).tone, 'warn')
  assert.equal(solveSummary(warned).showIssues, true)
})

test('状态机：失败保留完整原文、红色、可查看问题', () => {
  const record = createSolveRecord({ caseCount: 2 })
  failSolveRecord(record, '文档存在问题，已停止求解：\n构件 #7 的截面不存在')
  const summary = solveSummary(record)
  assert.equal(summary.phase, 'failed')
  assert.equal(summary.tone, 'error')
  assert.match(summary.detail, /构件 #7 的截面不存在/)
  assert.equal(summary.showIssues, true)
  assert.equal(summary.showResults, false)
})

test('日志：归一化畸形条目、超上限丢最早、复制文本完整', () => {
  const record = createSolveRecord({ caseCount: 1 })
  appendSolveLog(record, null)
  appendSolveLog(record, { level: 'unknown', scope: '', message: 42 })
  assert.equal(record.logs.length, 2)
  assert.equal(record.logs[0].level, 'info')
  assert.equal(record.logs[0].scope, 'run')
  assert.equal(record.logs[0].message, '')

  for (let index = 0; index < SOLVE_LOG_LIMIT + 5; index += 1) {
    appendSolveLog(record, { level: 'info', scope: 'run', message: `第 ${index} 条` })
  }
  assert.equal(record.logs.length, SOLVE_LOG_LIMIT)
  assert.ok(record.droppedLogs > 0, '丢掉的条数要如实记，不能假装完整')
  assert.match(record.logs.at(-1).message, new RegExp(`第 ${SOLVE_LOG_LIMIT + 4} 条`))
  assert.match(solveLogText(record), /INFO/)
})

test('formatLogClock：非法时间给占位，不抛', () => {
  assert.equal(formatLogClock('不是时间'), '--:--:--')
  assert.equal(formatLogClock(undefined), '--:--:--')
  assert.match(formatLogClock('2026-01-01T00:00:00.000Z'), /^\d{2}:\d{2}:\d{2}$/)
})

test('模态：以 modal 打开；求解中关闭按钮禁用、关不掉并提示原因', () => {
  resetSolveDialogForTests()
  const host = createDialogHost()
  const session = createSolveSession(host.api, {
    streamed: true,
    startedAt: 1000,
    projectName: '测试项目',
    caseCount: 2,
  })
  const mount = session.dialog
  assert.ok(mount, '宿主有 openDialog 时必须真的打开')
  const { options, headerClose } = host.last()
  assert.equal(options.modal, true, '求解模态必须有遮罩与焦点陷阱')
  assert.match(options.title, /测试项目/)

  assert.equal(mount.dom.closeButton.disabled, true)
  assert.equal(headerClose.disabled, true, '标题栏 ✕ 也要禁用（Esc 之外的第二个入口）')
  // Esc 走平台 onBeforeClose：求解中返回 false 并给可操作提示。
  assert.equal(options.onBeforeClose(), false)
  assert.match(host.notifications.at(-1).message, /求解进行中/)
  assert.equal(host.isClosed(), false)
})

test('模态：日志实时追加、自动滚底、完成后按钮启用、可关闭', () => {
  resetSolveDialogForTests()
  const host = createDialogHost()
  let viewed = 0
  let issuesViewed = 0
  const session = createSolveSession(host.api, {
    streamed: true,
    projectName: '门式刚架',
    caseCount: 3,
    onViewResults: () => {
      viewed += 1
    },
    onViewIssues: () => {
      issuesViewed += 1
    },
  })
  const mount = session.dialog
  mount.dom.list.scrollHeight = 180
  session.appendLog({
    at: '2026-01-01T00:00:00.000Z',
    level: 'info',
    scope: 'run',
    message: '开始求解',
  })
  session.appendLog({ level: 'info', scope: 'case:恒载', message: '工况「恒载」完成' })
  assert.equal(mount.record.logs.length, 2)
  assert.match(firstRowText(mount), /开始求解/)
  assert.match(firstRowText(mount), /工况「恒载」完成/)
  assert.equal(mount.dom.list.scrollTop, 180, '追加后必须自动滚到底')

  session.finish({ elapsedMs: 250, solverId: 'femrs', issues: [] })
  assert.equal(mount.dom.progress.hidden, true, '完成后进度条收起')
  assert.match(mount.dom.summary.className, /is-ok/)
  assert.equal(mount.dom.closeButton.disabled, false)
  assert.equal(mount.dom.resultsButton.hidden, false, '完成后出现「查看结果」')
  mount.dom.resultsButton.dispatch('click')
  assert.equal(viewed, 1)
  assert.equal(issuesViewed, 0)

  session.close()
  assert.equal(host.isClosed(), true)
  assert.equal(hasSolveDialogCache(), true, '关闭后缓存保留，供胶囊重开')
})

test('模态：警告琥珀 + 查看问题；失败红色 + 原文完整', () => {
  resetSolveDialogForTests()
  const host = createDialogHost()
  let issuesViewed = 0
  const session = createSolveSession(host.api, {
    streamed: true,
    onViewIssues: () => {
      issuesViewed += 1
    },
  })
  const mount = session.dialog
  session.finish({
    elapsedMs: 10,
    issues: [{ severity: 'warning', message: '模型有 1 条 warning' }],
  })
  assert.match(mount.dom.summary.className, /is-warn/)
  assert.equal(mount.dom.issuesButton.hidden, false, '有警告时出现「查看问题」')
  mount.dom.issuesButton.dispatch('click')
  assert.equal(issuesViewed, 1)

  const failedHost = createDialogHost()
  const failed = createSolveSession(failedHost.api, { streamed: true })
  failed.fail('求解失败（求解器 femrs）：\n构件 #7 的截面不存在\n请先补定义。')
  assert.match(failed.dialog.dom.summary.className, /is-error/)
  assert.match(failed.dialog.dom.summary.textContent, /构件 #7 的截面不存在/)
  assert.match(failed.dialog.dom.summary.textContent, /请先补定义/)
})

test('重开：关闭后 reopenSolveDialog 复用同一份日志记录', () => {
  resetSolveDialogForTests()
  const host = createDialogHost()
  const session = createSolveSession(host.api, { streamed: true, projectName: '项目 A' })
  const mount = session.dialog
  session.appendLog({ level: 'info', scope: 'run', message: '唯一的一条日志' })
  session.finish({ elapsedMs: 5, issues: [] })
  session.close()
  assert.equal(activeClosed(host), true)

  const reopened = reopenSolveDialog(host.api, {})
  assert.equal(reopened, true)
  assert.equal(host.openings.length, 2)
  const second = host.last()
  assert.match(second.options.title, /项目 A/)
  // 重开的是同一份记录：日志没有丢。
  const text = second.handle.body.textContent
  assert.match(text, /唯一的一条日志/)
  // 重放不能把日志再 append 回 record（否则每次重开都翻倍）。
  const reopenedList = findByClass(second.handle.body, 'bio-solve-log')[0]
  assert.equal(mount.record.logs.length, 1, '重开后 record 日志条数不变')
  assert.equal(reopenedList.childNodes.length, 1, '重开后 DOM 行数 = 日志条数')
})

test('重开：没有缓存时返回 false，胶囊退回结果落点', () => {
  resetSolveDialogForTests()
  const host = createDialogHost()
  assert.equal(hasSolveDialogCache(), false)
  assert.equal(reopenSolveDialog(host.api, {}), false)
})

test('回退：宿主没有流能力时先说明"完成后显示摘要"', () => {
  resetSolveDialogForTests()
  const host = createDialogHost()
  const session = createSolveSession(host.api, { streamed: false })
  assert.equal(session.record.streamed, false)
  assert.equal(session.record.logs.length, 1)
  assert.match(session.record.logs[0].message, /不支持实时日志/)
})

test('快捷键：求解中吞掉 Ctrl+Z/Y、Delete、F5、Esc 与绘图字符键', () => {
  resetSolveDialogForTests()
  const host = createDialogHost()
  createSolveSession(host.api, { streamed: true })
  const { doc } = host.last()
  const calls = []
  const event = (key, extra = {}) => ({
    key,
    preventDefault: () => calls.push(`prevent:${key}`),
    stopPropagation: () => calls.push(`stop:${key}`),
    ...extra,
  })

  doc.dispatch('keydown', event('z', { ctrlKey: true }))
  doc.dispatch('keydown', event('Delete'))
  doc.dispatch('keydown', event('F5'))
  doc.dispatch('keydown', event('Escape'))
  doc.dispatch('keydown', event('b'))
  assert.deepEqual(calls, [
    'prevent:z',
    'stop:z',
    'prevent:Delete',
    'stop:Delete',
    'prevent:F5',
    'stop:F5',
    'prevent:Escape',
    'stop:Escape',
    'prevent:b',
    'stop:b',
  ])

  // 求解结束后放行：Esc 交给平台去关窗口。
  const session = createSolveSession(host.api, { streamed: true })
  session.finish({ elapsedMs: 1, issues: [] })
  const before = calls.length
  host.last().doc.dispatch('keydown', event('Escape'))
  assert.equal(calls.length, before, '完成后不该再吞 Esc')
})

test('isBlockedShortcut：普通输入键/组合键的边界', () => {
  assert.equal(isBlockedShortcut({ key: 'Control', ctrlKey: true }), false)
  assert.equal(isBlockedShortcut({ key: 'Tab' }), false)
  assert.equal(isBlockedShortcut({ key: 'z', ctrlKey: true }), true)
  assert.equal(isBlockedShortcut({ key: 'Z', metaKey: true }), true)
  assert.equal(isBlockedShortcut({ key: 'a', altKey: true }), false)
})

test('installShortcutGuard：没有 addEventListener 的文档返回空解除函数', () => {
  const dispose = installShortcutGuard({}, () => true)
  assert.equal(typeof dispose, 'function')
  assert.doesNotThrow(() => dispose())
})

test('solveSubtitle：求解器未知时显示待定，不编造名字', () => {
  const record = createSolveRecord({ projectName: 'X', caseCount: 4, startedAt: 0 })
  assert.match(solveSubtitle(record), /待定/)
  assert.match(solveSubtitle(record), /4/)
})

/** 假宿主是否真的关闭过（最后一个打开的句柄）。 */
function activeClosed(host) {
  return host.isClosed()
}

test('openSolveDialog：宿主没有 openDialog 时返回 undefined，不崩', () => {
  resetSolveDialogForTests()
  assert.equal(openSolveDialog({}, {}), undefined)
  assert.equal(openSolveDialog(null, {}), undefined)
})


test('无 openDialog 的宿主：每次求解新建记录，不复用上一次的日志', () => {
  resetSolveDialogForTests()
  const api = { notify() {} }
  const first = createSolveSession(api, { streamed: false, caseCount: 1 })
  first.appendLog({ level: 'info', scope: 'run', message: '第一次运行' })
  first.finish({ elapsedMs: 1, issues: [] })
  const second = createSolveSession(api, { streamed: true, caseCount: 9 })
  assert.notEqual(second.record, first.record, '新求解必须是新记录')
  assert.equal(second.record.logs.length, 0, '不能把上一次的日志带过来')
  assert.equal(second.record.caseCount, 9)
})


test('模态副标题：求解器未定时写「待定」，完成后更新为真实求解器', () => {
  resetSolveDialogForTests()
  const host = createDialogHost()
  const session = createSolveSession(host.api, {
    streamed: true,
    projectName: '门式刚架',
    caseCount: 2,
    startedAt: Date.UTC(2026, 0, 1, 0, 0, 0),
  })
  const subtitle = session.dialog.dom.subtitle
  assert.match(subtitle.textContent, /待定/)
  assert.match(subtitle.textContent, /2/)
  assert.equal(subtitle.textContent.split('·').length, 3, '求解器 · 工况数 · 开始时间三段')
  session.finish({ elapsedMs: 10, solverId: 'femrs', issues: [] })
  assert.match(subtitle.textContent, /femrs/)
  assert.doesNotMatch(subtitle.textContent, /待定/)
})


/* ───────────────── P2b：原语按钮 / 状态 chip ───────────────── */

/**
 * 带 `api.ui` 的假宿主：原语用最小替身，记录每次 update，验证求解对话框
 * **用原语而不是原生按钮**（真实浏览器里两者 DOM 结构一致，但 update 路径
 * 不同：禁用/隐藏必须走句柄，直接改元素属性会让原语内部状态不一致）。
 */
function createPrimitiveDialogHost() {
  const host = createDialogHost()
  const injected = []
  const updates = []
  const destroyed = []
  const ui = {
    Button(props, options) {
      const doc = options?.doc ?? createStubDocument()
      const element = doc.createElement('button')
      element.className = `bio-ui-btn bio-ui-btn--sm ${props.className ?? ''}`.trim()
      element.textContent = props.label
      const state = { disabled: props.disabled === true }
      element.disabled = state.disabled
      const click = () => {
        if (!state.disabled) props.onClick?.()
      }
      element.addEventListener('click', click)
      return {
        element,
        update(patch) {
          updates.push({ role: element.dataset.solveAction ?? '', patch })
          if (patch.disabled !== undefined) {
            state.disabled = patch.disabled
            element.disabled = patch.disabled
          }
          if (patch.title !== undefined) element.title = patch.title ?? ''
        },
        destroy() {
          destroyed.push(element.dataset.solveAction ?? 'button')
          element.removeEventListener('click', click)
          element.remove()
        },
      }
    },
    StatusChip(props) {
      const element = createStubDocument().createElement('span')
      element.className = `bio-ui-chip bio-ui-chip--${props.tone ?? 'muted'} ${props.className ?? ''}`.trim()
      element.textContent = props.text
      return {
        element,
        update(patch) {
          updates.push({ role: 'status', patch })
          if (patch.text !== undefined) element.textContent = patch.text
          if (patch.tone !== undefined) {
            element.className = element.className.replace(/bio-ui-chip--\w+/, `bio-ui-chip--${patch.tone}`)
          }
        },
        destroy() {
          destroyed.push('status')
        },
      }
    },
  }
  host.api.ui = ui
  host.api.injectStylesOnce = (id, css, options) => {
    injected.push({ id, css, doc: options?.doc })
  }
  return { ...host, injected, updates, destroyed }
}

test('P2b：有 api.ui 时按钮/状态 chip 走原语；禁用与显隐走句柄 update', () => {
  resetSolveDialogForTests()
  const host = createPrimitiveDialogHost()
  const session = createSolveSession(host.api, {
    streamed: true,
    projectName: '门式刚架',
    caseCount: 2,
    startedAt: 1000,
  })
  const mount = session.dialog
  assert.ok(mount)
  for (const element of [
    mount.dom.copyButton,
    mount.dom.resultsButton,
    mount.dom.issuesButton,
    mount.dom.closeButton,
  ]) {
    assert.match(element.className, /bio-ui-btn/, '按钮应是原语（不是自拼原生按钮）')
    assert.equal(element.className.includes('bio-solve-button'), false, '原语路径不再套兜底按钮类')
  }
  assert.match(mount.dom.statusChip.className, /bio-ui-chip/, '状态用原语 StatusChip')
  assert.match(mount.dom.statusChip.textContent, /求解中/)

  // 求解中：关闭按钮禁用走 update（原生 disabled 同步），结果/问题按钮隐藏。
  assert.equal(mount.dom.closeButton.disabled, true)
  assert.equal(mount.dom.closeButton.title, '求解进行中，不能关闭。')
  assert.equal(mount.dom.resultsButton.hidden, true)
  assert.equal(mount.dom.issuesButton.hidden, true)

  session.finish({ elapsedMs: 10, solverId: 'femrs', issues: [] })
  assert.equal(mount.dom.closeButton.disabled, false)
  assert.equal(mount.dom.resultsButton.hidden, false)
  assert.match(mount.dom.statusChip.textContent, /求解完成/)
  const disabledUpdates = host.updates.filter(
    (entry) => entry.role === 'close' && entry.patch.disabled !== undefined,
  )
  assert.ok(disabledUpdates.length >= 2, '关闭按钮禁用状态必须经原语 update 同步')

  session.close()
  assert.ok(host.destroyed.includes('close'), '关闭窗口要销毁原语句柄')
  assert.ok(host.destroyed.includes('status'), '关闭窗口要销毁状态 chip')
})

test('P2b：求解对话框样式只引用 token，经 injectStylesOnce 注入一次', () => {
  resetSolveDialogForTests()
  const host = createPrimitiveDialogHost()
  const session = createSolveSession(host.api, { streamed: true, projectName: '项目 A' })
  const mount = session.dialog
  const inject = host.injected.filter((entry) => entry.id === 'bio-workbench.solve-dialog')
  assert.equal(inject.length, 1, '同一文档只注入一次')
  assert.match(inject[0].css, /var\(--bio-control-sm\)/)
  assert.doesNotMatch(inject[0].css, /#[0-9a-fA-F]{3,8}\b/, '不允许裸 hex')
  assert.doesNotMatch(inject[0].css, /\brgba?\(/, '不允许裸 rgb/rgba')
  assert.equal(SOLVE_STYLES, inject[0].css)

  // 求解中不可关闭：走 onBeforeClose 的提示文案与 P93 一致。
  const options = host.last().options
  assert.equal(options.onBeforeClose(), false)
  assert.match(host.notifications.at(-1).message, /求解进行中/)
  mount.close()
})

/* ─────────────── P9：取消求解（worker 可终止） ─────────────── */

test('取消：记录进入 cancelled（不是 failed），摘要与状态都显示「已取消」', () => {
  const record = createSolveRecord({ streamed: true })
  record.startedAt = Date.now() - 1630
  cancelSolveRecord(record)
  assert.equal(record.phase, 'cancelled')
  assert.equal(record.error, null, '取消没有错误原文')
  assert.equal(record.errors, 0, '取消不产生错误计数')
  const summary = solveSummary(record)
  assert.equal(summary.phase, 'cancelled')
  assert.equal(summary.tone, 'warn')
  assert.match(summary.label, /已取消/)
  assert.equal(summary.showResults, false, '取消没有结果可看')
  assert.equal(summary.showIssues, false)
})

test('取消：宿主提供 onCancel 时出现按钮；点了带 solveId 调用，再收到 cancelled 收尾', async () => {
  resetSolveDialogForTests()
  const host = createDialogHost()
  const calls = []
  const session = createSolveSession(host.api, {
    streamed: true,
    onCancel: async (info) => {
      calls.push(info)
    },
  })
  const mount = session.dialog
  // 首行 start 之前没有 solveId：按钮先出现（流式），但取消要等 id。
  assert.equal(mount.dom.cancelButton.hidden, false, '流式求解必须有取消入口')
  assert.equal(session.setSolveId('solve-abc-9'), true)
  assert.equal(mount.record.solveId, 'solve-abc-9')

  mount.dom.cancelButton.dispatch('click')
  assert.deepEqual(calls, [{ solveId: 'solve-abc-9' }], '取消必须带本次请求的 solveId')
  assert.equal(mount.dom.cancelButton.disabled, true, '点过就禁用，避免重复 POST')
  await new Promise((resolvePromise) => setTimeout(resolvePromise, 0))
  assert.match(firstRowText(mount), /正在取消求解/)

  session.cancelled({ elapsedMs: 1630 })
  assert.equal(mount.record.phase, 'cancelled')
  assert.match(mount.dom.summary.className, /is-warn/)
  assert.match(mount.dom.summary.textContent, /已取消/)
  assert.equal(mount.dom.cancelButton.hidden, true, '取消后按钮复位')
  assert.equal(mount.dom.progress.hidden, true, '取消后进度条停止')
  assert.equal(mount.dom.closeButton.disabled, false, '取消后界面解除阻塞')
  assert.match(firstRowText(mount), /求解已取消/)
})

test('取消：没有 onCancel（旧宿主 / 非流式）时不显示取消按钮', () => {
  resetSolveDialogForTests()
  const host = createDialogHost()
  const session = createSolveSession(host.api, { streamed: true })
  assert.equal(session.dialog.dom.cancelButton.hidden, true)
  assert.equal(session.dialog.cancel(), false, '没有取消通道时程序化取消也必须返回 false')
})
