/**
 * 「结果 · 变形与模态」两个下拉（放大 / 着色）的单元测试。
 *
 * 钉住 P72 用户裁决的交互契约：
 *
 *  1. **入口只在功能区**：`struct.result.scale-mode`（order 13）与
 *     `struct.result.contour`（order 14），与振型/阶次同组；
 *  2. **放大只有两种模式**：自适应 / 用户指定；用户指定走非模态对话框，
 *     确定写 `store.scale`（4 位有效数字）并切 custom，取消不改，非法输入
 *     就地报错且不关窗；
 *  3. **着色四个选项**：位移矢量长度 + 全局 Ux/Uy/Uz；**不出现结点局部
 *     三个分量**（当前文档没有结点局部轴实体）；
 *  4. **启用规则**：放大仅变形视图；着色变形 + 振型；其它视图禁用并给出
 *     可操作原因。
 *
 * 对话框用假 `openDialog`（同形句柄 + 假文档）捕获 body/footer 并触发按钮，
 * 不 import bio-ui、不需要真实浏览器。
 */
import assert from 'node:assert/strict'
import test from 'node:test'

import { translate } from './i18n.js'
import { structMessages } from './messages.js'
import { RESULT_GROUP_DEFORMATION, RESULT_TAB, createResultCommands } from './view-commands.js'

const zh = (key, params) => translate('zh-CN', key, params)

/* ────────────────────────────── 假 DOM ────────────────────────────── */

/** 足够支撑本对话框的最小元素替身（append / 文本 / 样式 / 事件 / value）。 */
class StubElement {
  constructor(tagName, ownerDocument) {
    this.nodeType = 1
    this.tagName = String(tagName).toUpperCase()
    this.ownerDocument = ownerDocument
    this.parentNode = null
    this.childNodes = []
    this.className = ''
    this.title = ''
    this.style = { cssText: '', display: '' }
    this.dataset = {}
    this.listeners = new Map()
    this.value = ''
    this.type = ''
    this.step = ''
    this.min = ''
    this.tabIndex = -1
  }

  append(...nodes) {
    for (const node of nodes) {
      if (node === null || node === undefined) continue
      const child =
        typeof node === 'string' || typeof node === 'number'
          ? this.ownerDocument.createTextNode(String(node))
          : node
      child.parentNode = this
      this.childNodes.push(child)
    }
  }

  get children() {
    return this.childNodes.filter((child) => child.nodeType === 1)
  }

  get textContent() {
    return this.childNodes.map((child) => child.textContent).join('')
  }

  set textContent(value) {
    for (const child of this.childNodes) child.parentNode = null
    this.childNodes = []
    if (value !== '') this.append(this.ownerDocument.createTextNode(String(value)))
  }

  addEventListener(type, handler) {
    const list = this.listeners.get(type) ?? []
    list.push(handler)
    this.listeners.set(type, list)
  }

  dispatch(type, extra = {}) {
    for (const handler of [...(this.listeners.get(type) ?? [])]) {
      handler({ type, target: this, ...extra })
    }
  }
}

class StubText {
  constructor(text, ownerDocument) {
    this.nodeType = 3
    this.ownerDocument = ownerDocument
    this.text = String(text)
    this.parentNode = null
  }

  get textContent() {
    return this.text
  }

  set textContent(value) {
    this.text = String(value)
  }
}

class StubDocument {
  createElement(tagName) {
    return new StubElement(tagName, this)
  }

  createTextNode(text) {
    return new StubText(text, this)
  }
}

/** 按 class 递归找元素（与 workbench 测试的 findByClass 同一语义）。 */
function findByClass(node, className) {
  const result = []
  const walk = (current) => {
    if (current === null || current === undefined || current.nodeType !== 1) return
    if (current.className.split(/\s+/).filter(Boolean).includes(className)) result.push(current)
    for (const child of current.childNodes) walk(child)
  }
  walk(node)
  return result
}

function byClass(root, className) {
  const found = findByClass(root, className)
  assert.equal(found.length, 1, `期望恰好一个 .${className}，实际 ${found.length}`)
  return found[0]
}

/* ────────────────────────────── 夹具 ────────────────────────────── */

function createResultStore(initial = {}) {
  const values = {
    resultView: 'deformation',
    deformationScaleMode: 'auto',
    scale: 1,
    deformationContour: 'magnitude',
    ...initial,
  }
  const calls = []
  return {
    calls,
    get resultView() {
      return values.resultView
    },
    set resultView(value) {
      values.resultView = value
    },
    get deformationScaleMode() {
      return values.deformationScaleMode
    },
    set deformationScaleMode(value) {
      values.deformationScaleMode = value
    },
    get scale() {
      return values.scale
    },
    set scale(value) {
      values.scale = value
    },
    get deformationContour() {
      return values.deformationContour
    },
    set deformationContour(value) {
      values.deformationContour = value
    },
    /** 自适应夹具：固定 ×40，便于标题断言；custom 直接用 scale。 */
    effectiveDeformationScale() {
      return values.deformationScaleMode === 'custom' ? values.scale : 40
    },
    setScale(value) {
      calls.push(`setScale:${String(value)}`)
      values.scale = value
    },
    setDeformationScaleMode(mode) {
      calls.push(`setDeformationScaleMode:${String(mode)}`)
      values.deformationScaleMode = mode
    },
    setDeformationContour(mode) {
      calls.push(`setDeformationContour:${String(mode)}`)
      values.deformationContour = mode
    },
  }
}

function createDialogHost() {
  const doc = new StubDocument()
  const opened = []
  const refreshes = []
  const api = {
    openDialog(options) {
      const root = doc.createElement('div')
      const body = doc.createElement('div')
      const footer = doc.createElement('footer')
      root.append(body, footer)
      let closed = false
      const handle = {
        root,
        body,
        footer,
        setTitleSuffix() {},
        close() {
          if (closed) return
          closed = true
          options.onClose?.()
        },
      }
      opened.push({ options, handle, body, footer, isClosed: () => closed })
      return handle
    },
    shell: {
      ribbon: {
        refresh() {
          refreshes.push('refresh')
        },
      },
    },
  }
  return { api, opened, refreshes, doc, last: () => opened[opened.length - 1] }
}

function byId(commands) {
  return new Map(commands.map((command) => [command.id, command]))
}

const titleOf = (command) => (typeof command.title === 'function' ? command.title() : command.title)

/* ─────────────────────────── 注册契约 ─────────────────────────── */

test('放大 / 着色：id、tab、group、order 与「变形与模态」组一致（13/14，紧随阶次 12）', () => {
  const commands = createResultCommands({ store: createResultStore() })
  const map = byId(commands)
  const scale = map.get('struct.result.scale-mode')
  const contour = map.get('struct.result.contour')
  assert.ok(scale !== undefined, '缺少放大下拉')
  assert.ok(contour !== undefined, '缺少着色下拉')
  for (const command of [scale, contour]) {
    assert.equal(command.kind, 'dropdown')
    assert.equal(command.tab, RESULT_TAB)
    assert.equal(command.group, RESULT_GROUP_DEFORMATION)
    assert.equal(command.groupLabel(), zh('struct.group.deformation'))
    assert.equal(typeof command.options, 'function')
    assert.equal(typeof command.selected, 'function')
    assert.equal(typeof command.select, 'function')
    assert.equal(typeof command.enabled, 'function')
    assert.equal(typeof command.disabledReason, 'function')
  }
  assert.equal(scale.order, 13)
  assert.equal(contour.order, 14)
  // 不能抢阶次下拉的 12，也不能落到下一组「内力」的 20。
  assert.equal(scale.order > 12 && scale.order < 20, true)
  assert.equal(contour.order > scale.order, true)
})

/* ─────────────────────────── 放大模式 ─────────────────────────── */

test('放大：options 只有 auto/custom；custom 文案带当前用户倍数', () => {
  const store = createResultStore({ scale: 37.23456 })
  const scale = byId(createResultCommands({ store })).get('struct.result.scale-mode')
  assert.deepEqual(scale.options(), [
    { value: 'auto', label: zh('struct.result.scaleMode.auto') },
    { value: 'custom', label: zh('struct.result.scaleMode.custom', { scale: '37.23' }) },
  ])
  assert.equal(scale.selected(), 'auto')

  store.deformationScaleMode = 'custom'
  assert.equal(scale.selected(), 'custom')
  // 坏模式（旧 store / 手改 localStorage）按 auto 处理，不返回第三个值。
  store.deformationScaleMode = 'real'
  assert.equal(scale.selected(), 'auto')
})

test('放大：标题含**有效**倍数——自适应显示算出来的值，用户指定显示 scale', () => {
  const store = createResultStore()
  const scale = byId(createResultCommands({ store })).get('struct.result.scale-mode')
  assert.equal(titleOf(scale), '放大：自适应 ×40')

  store.deformationScaleMode = 'custom'
  store.scale = 37.23456
  assert.equal(titleOf(scale), '放大：×37.23（用户指定）')

  // 用户指定 ×1 是真实位移，不需要额外一句"真实比例"（图例里有）。
  store.scale = 1
  assert.equal(titleOf(scale), '放大：×1（用户指定）')
})

test('放大：切回自适应直接写 mode 并提示；不打开对话框', () => {
  const store = createResultStore({ deformationScaleMode: 'custom', scale: 50 })
  const host = createDialogHost()
  const reports = []
  const scale = byId(
    createResultCommands({ store, api: host.api, report: (message) => reports.push(message) }),
  ).get('struct.result.scale-mode')

  assert.equal(scale.select('auto'), zh('struct.result.scaleMode.autoToast'))
  assert.equal(store.deformationScaleMode, 'auto')
  assert.deepEqual(store.calls, ['setDeformationScaleMode:auto'])
  assert.equal(host.opened.length, 0, '切自适应不该开对话框')
  assert.deepEqual(reports, [zh('struct.result.scaleMode.autoToast')])
})

test('放大：用户指定打开**非模态**小对话框（标题/当前值/说明）', () => {
  const store = createResultStore({ scale: 12.5 })
  const host = createDialogHost()
  const scale = byId(createResultCommands({ store, api: host.api })).get('struct.result.scale-mode')

  scale.select('custom')
  assert.equal(host.opened.length, 1)
  const { options, body } = host.last()
  assert.equal(options.title, zh('struct.result.scaleMode.dialog.title'))
  assert.notEqual(options.modal, true, '必须是可边看画布边改的非模态窗口；不能传 modal:true')
  assert.equal(typeof options.id, 'string')
  assert.equal(byClass(body, 'deformation-scale-input').value, '12.5')
  assert.match(byClass(body, 'deformation-scale-hint').textContent, /8%/)
})

test('放大：对话框确定 → 写 scale（4 位有效数字）并切 custom；取消不改', () => {
  const store = createResultStore({ scale: 50 })
  const host = createDialogHost()
  const reports = []
  const hostApi = host.api
  const scale = byId(
    createResultCommands({ store, api: hostApi, report: (message) => reports.push(message) }),
  ).get('struct.result.scale-mode')

  scale.select('custom')
  const first = host.last()
  const input = byClass(first.body, 'deformation-scale-input')
  input.value = '37.23456'
  byClass(first.footer, 'deformation-scale-ok').dispatch('click')

  assert.equal(store.scale, 37.23, '保留 4 位有效数字')
  assert.equal(store.deformationScaleMode, 'custom')
  assert.deepEqual(store.calls, ['setScale:37.23', 'setDeformationScaleMode:custom'])
  assert.equal(first.isClosed(), true, '确定后应关窗')
  assert.deepEqual(reports, [zh('struct.result.scaleMode.applied', { scale: '37.23' })])
  assert.deepEqual(host.refreshes, ['refresh'], '下拉文字要刷新')

  // 再打开一次点取消：不改 store、关窗。
  store.calls.length = 0
  reports.length = 0
  scale.select('custom')
  const second = host.last()
  byClass(second.body, 'deformation-scale-input').value = '999'
  byClass(second.footer, 'deformation-scale-cancel').dispatch('click')
  assert.equal(second.isClosed(), true)
  assert.equal(store.scale, 37.23, '取消不得写 scale')
  assert.equal(store.deformationScaleMode, 'custom', '取消不得改模式')
  assert.deepEqual(store.calls, [])
  assert.deepEqual(reports, [])
})

test('放大：对话框非法输入 → 就地报错、不关窗、不写 store；改对后可确定', () => {
  const store = createResultStore({ scale: 50 })
  const host = createDialogHost()
  const scale = byId(createResultCommands({ store, api: host.api })).get(
    'struct.result.scale-mode',
  )
  scale.select('custom')
  const { body, footer, isClosed } = host.last()
  const input = byClass(body, 'deformation-scale-input')
  const error = byClass(body, 'deformation-scale-error')
  const ok = byClass(footer, 'deformation-scale-ok')

  for (const bad of ['0', '-3', 'abc', '']) {
    input.value = bad
    ok.dispatch('click')
    assert.equal(isClosed(), false, `非法输入 ${JSON.stringify(bad)} 不得关窗`)
    assert.equal(error.textContent, zh('struct.result.scaleMode.dialog.invalid'))
    assert.equal(store.scale, 50, `非法输入 ${JSON.stringify(bad)} 不得写 scale`)
    assert.deepEqual(store.calls, [])
  }

  input.value = '1'
  ok.dispatch('click')
  assert.equal(isClosed(), true)
  assert.equal(store.scale, 1, '输入 1 = 真实位移')
  assert.deepEqual(store.calls, ['setScale:1', 'setDeformationScaleMode:custom'])
})

test('放大：宿主没有对话框能力时明确提示，不静默失败', () => {
  const store = createResultStore()
  const reports = []
  const scale = byId(
    createResultCommands({ store, report: (message) => reports.push(message) }),
  ).get('struct.result.scale-mode')
  assert.equal(scale.select('custom'), zh('struct.result.scaleMode.no-dialog'))
  assert.deepEqual(store.calls, [])
  assert.deepEqual(reports, [zh('struct.result.scaleMode.no-dialog')])
})

/* ─────────────────────────── 着色模式 ─────────────────────────── */

test('着色：四个选项 = 位移矢量长度 + 全局 Ux/Uy/Uz（不含结点局部三向）', () => {
  const store = createResultStore()
  const contour = byId(createResultCommands({ store })).get('struct.result.contour')
  const options = contour.options()
  assert.deepEqual(
    options.map((option) => option.value),
    ['magnitude', 'ux', 'uy', 'uz'],
  )
  assert.deepEqual(
    options.map((option) => option.label),
    [
      zh('struct.contour.menu.magnitude'),
      zh('struct.contour.menu.ux'),
      zh('struct.contour.menu.uy'),
      zh('struct.contour.menu.uz'),
    ],
  )
  // 局部坐标轴三分量暂不显示：当前文档没有结点局部轴实体，不能伪造选项。
  for (const option of options) {
    assert.doesNotMatch(option.label, /局部|local/i)
  }
  assert.equal(contour.selected(), 'magnitude')
  // 坏值（旧 store / 手改偏好）回落到默认幅值模式，不返回未定义。
  store.deformationContour = 'local-x'
  assert.equal(contour.selected(), 'magnitude')
})

test('着色：标题随模式变化；select 写 store、提示并刷新功能区', () => {
  const store = createResultStore()
  const host = createDialogHost()
  const reports = []
  const contour = byId(
    createResultCommands({ store, api: host.api, report: (message) => reports.push(message) }),
  ).get('struct.result.contour')

  assert.equal(titleOf(contour), zh('struct.result.contour.title', {
    label: zh('struct.contour.menu.magnitude'),
  }))

  assert.equal(
    contour.select('ux'),
    zh('struct.result.contour.toast', { label: zh('struct.contour.menu.ux') }),
  )
  assert.equal(store.deformationContour, 'ux')
  assert.deepEqual(store.calls, ['setDeformationContour:ux'])
  assert.deepEqual(host.refreshes, ['refresh'])
  assert.equal(titleOf(contour), zh('struct.result.contour.title', {
    label: zh('struct.contour.menu.ux'),
  }))

  // 非法值忽略：不写坏状态、不提示。
  store.calls.length = 0
  assert.equal(contour.select('local-x'), undefined)
  assert.deepEqual(store.calls, [])
})

/* ─────────────────────────── 启用规则 ─────────────────────────── */

test('启用规则：放大仅变形视图；着色变形 + 振型；其它视图给出原因', () => {
  const store = createResultStore({ resultView: 'deformation' })
  const map = byId(createResultCommands({ store }))
  const scale = map.get('struct.result.scale-mode')
  const contour = map.get('struct.result.contour')

  assert.equal(scale.enabled(), true)
  assert.equal(scale.disabledReason(), null)
  assert.equal(contour.enabled(), true)
  assert.equal(contour.disabledReason(), null)

  for (const view of ['stress', 'momentW', 'none']) {
    store.resultView = view
    assert.equal(scale.enabled(), false, `${view} 视图不应启用放大`)
    assert.equal(contour.enabled(), false, `${view} 视图不应启用着色`)
    assert.equal(scale.disabledReason(), zh('struct.result.scaleMode.disabled'))
    assert.equal(contour.disabledReason(), zh('struct.result.contour.disabled'))
  }
})

test('启用规则：模态/屈曲并入变形视图后，放大仍按模态归一化禁用；着色仍可用', () => {
  for (const caseType of ['modal', 'buckling']) {
    const store = createResultStore({ resultView: 'deformation' })
    store.caseTypeOf = () => caseType
    const map = byId(createResultCommands({ store }))
    const scale = map.get('struct.result.scale-mode')
    const contour = map.get('struct.result.contour')
    assert.equal(scale.enabled(), false, `${caseType} 的变形视图不应用放大倍数`)
    assert.equal(scale.disabledReason(), zh('struct.result.scaleMode.disabled'))
    assert.equal(contour.enabled(), true, `${caseType} 与位移共用着色`)
  }
})

/* ─────────────────────────── 词条 ─────────────────────────── */

test('i18n：放大/着色的功能区与对话框词条中英成对', () => {
  const keys = [
    'struct.contour.menu.magnitude',
    'struct.contour.menu.ux',
    'struct.contour.menu.uy',
    'struct.contour.menu.uz',
    'struct.contour.title.magnitude',
    'struct.contour.title.ux',
    'struct.contour.title.uy',
    'struct.contour.title.uz',
    'struct.result.scaleMode.auto',
    'struct.result.scaleMode.custom',
    'struct.result.scaleMode.title.auto',
    'struct.result.scaleMode.title.custom',
    'struct.result.scaleMode.disabled',
    'struct.result.scaleMode.autoToast',
    'struct.result.scaleMode.applied',
    'struct.result.scaleMode.no-dialog',
    'struct.result.scaleMode.dialog.title',
    'struct.result.scaleMode.dialog.label',
    'struct.result.scaleMode.dialog.hint',
    'struct.result.scaleMode.dialog.invalid',
    'struct.result.contour.title',
    'struct.result.contour.toast',
    'struct.result.contour.disabled',
    'struct.viewport.legend.deformation',
    'struct.viewport.legend.scale.auto',
    'struct.viewport.legend.scale.real',
    'struct.viewport.legend.scale.custom',
  ]
  for (const key of keys) {
    assert.equal(typeof structMessages['zh-CN'][key], 'string', `${key} 缺中文词条`)
    assert.equal(typeof structMessages['en-US'][key], 'string', `${key} 缺英文词条`)
    assert.notEqual(structMessages['zh-CN'][key], '')
    assert.notEqual(structMessages['en-US'][key], '')
  }
  // 选项文案是用户能读到的定义：写清"全局"是为了和将来的局部分量区分。
  assert.match(structMessages['zh-CN']['struct.contour.menu.ux'], /全局/)
})
