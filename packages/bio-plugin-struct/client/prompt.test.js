/**
 * 画布顶部提示条的单元测试（node --test，DOM 替身，无浏览器）。
 *
 * 这里钉住的是**用户能看到的行为与契约**，不是实现细节：
 *
 *  - **idle 整体隐藏**：画布上方只留 HUD，不再有"选择构件，或从功能区开始
 *    一个新命令"这类常驻文案；
 *  - command / busy / error 各自的可见内容：command 的步骤 chip + 可选项 +
 *    取消 Esc、busy 的条件取消、error 的重试；
 *  - `steps` 渲染成 `label value ✓`，未完成步骤不画 ✓；
 *  - 选项/取消/重试**点下去真的回调**（disabled 的不回调，并带原因）；
 *  - clear/destroy 清空 DOM、隐藏带子、解绑 Esc；
 *  - 提示条**不改 host 的定位/高度**——HUD 10px、提示条 48px 的预留不能被它冲掉。
 *
 * DOM 替身只实现提示条用到的 API（没有 innerHTML / classList / querySelector）：
 * 提示条若用了没实现的 API，测试会以 TypeError 失败，而不是在浏览器里才崩。
 */
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import test from 'node:test'

import * as promptModule from './prompt.js'
import { PROMPT_STATES, createPromptBar } from './prompt.js'

/* ────────────────────────────── DOM 替身 ────────────────────────────── */

class StubText {
  constructor(text, ownerDocument) {
    this.nodeType = 3
    this.text = String(text)
    this.parentNode = null
    this.ownerDocument = ownerDocument
  }

  get textContent() {
    return this.text
  }

  set textContent(value) {
    this.text = String(value)
  }
}

class StubElement {
  constructor(tagName, ownerDocument) {
    this.nodeType = 1
    this.tagName = String(tagName).toUpperCase()
    this.ownerDocument = ownerDocument
    this.parentNode = null
    this.childNodes = []
    this.className = ''
    this.title = ''
    this.type = ''
    this.disabled = false
    this.value = ''
    this.style = { cssText: '' }
    this.dataset = {}
    this.attributes = {}
    this.listeners = new Map()
  }

  append(...nodes) {
    for (const node of nodes) {
      if (node === null || node === undefined) continue
      const child =
        typeof node === 'string' || typeof node === 'number'
          ? this.ownerDocument.createTextNode(String(node))
          : node
      if (typeof child !== 'object' || child === null) continue
      child.parentNode = this
      this.childNodes.push(child)
    }
  }

  replaceChildren(...nodes) {
    for (const child of this.childNodes) child.parentNode = null
    this.childNodes = []
    this.append(...nodes)
  }

  get firstChild() {
    return this.childNodes[0]
  }

  get textContent() {
    return this.childNodes.map((child) => child.textContent).join('')
  }

  set textContent(value) {
    this.replaceChildren()
    if (value !== '') this.append(this.ownerDocument.createTextNode(String(value)))
  }

  setAttribute(name, value) {
    this.attributes[name] = String(value)
  }

  getAttribute(name) {
    return this.attributes[name]
  }

  addEventListener(type, handler) {
    const list = this.listeners.get(type) ?? []
    list.push(handler)
    this.listeners.set(type, list)
  }

  removeEventListener(type, handler) {
    const list = this.listeners.get(type) ?? []
    this.listeners.set(
      type,
      list.filter((item) => item !== handler),
    )
  }

  dispatch(type, event = {}) {
    const payload = {
      type,
      target: event.target ?? this,
      ...event,
      preventDefault() {},
    }
    for (const handler of [...(this.listeners.get(type) ?? [])]) handler(payload)
    return payload
  }
}

class StubDocument {
  constructor() {
    this.listeners = new Map()
    this.body = new StubElement('body', this)
  }

  createElement(tagName) {
    return new StubElement(tagName, this)
  }

  createTextNode(text) {
    return new StubText(text, this)
  }

  addEventListener(type, handler) {
    const list = this.listeners.get(type) ?? []
    list.push(handler)
    this.listeners.set(type, list)
  }

  removeEventListener(type, handler) {
    const list = this.listeners.get(type) ?? []
    this.listeners.set(
      type,
      list.filter((item) => item !== handler),
    )
  }

  dispatch(type, event = {}) {
    const payload = {
      type,
      target: event.target ?? this.body,
      ...event,
      preventDefault() {},
    }
    for (const handler of [...(this.listeners.get(type) ?? [])]) handler(payload)
    return payload
  }

  listenerCount(type) {
    return (this.listeners.get(type) ?? []).length
  }
}

/** 造一份替身文档 + host + 提示条；host 的定位/高度模仿视口预留的写法。 */
function mountBar() {
  const document = new StubDocument()
  const host = document.createElement('div')
  host.className = 'bio-vprompt'
  host.style.cssText =
    'position:absolute;left:10px;right:10px;top:48px;height:32px;display:none;' +
    'pointer-events:none;z-index:14;'
  const bar = createPromptBar(host)
  return { document, host, bar }
}

/** 递归收集元素（不含文本节点）。 */
function elements(root, predicate, result = []) {
  if (root === null || root === undefined || root.nodeType !== 1) return result
  if (predicate(root)) result.push(root)
  for (const child of root.childNodes) elements(child, predicate, result)
  return result
}

const buttons = (root) => elements(root, (element) => element.tagName === 'BUTTON')

/** 按可见文字找按钮（用户能点的就是这些）。 */
function buttonWith(root, label) {
  const found = buttons(root).find((button) => button.textContent === label)
  assert.ok(found, `找不到按钮「${label}」，实际有：${buttons(root).map((b) => b.textContent).join(' | ')}`)
  return found
}

/* ────────────────────────────── 纯函数 ────────────────────────────── */

test('idle 文案已删除：常量与“选中上下文”helper 都不再导出（防止常驻提示又冒出来）', () => {
  assert.equal('IDLE_EMPTY_TEXT' in promptModule, false)
  assert.equal('selectionPromptText' in promptModule, false)
})

test('PROMPT_STATES：恰好四态', () => {
  assert.deepEqual([...PROMPT_STATES], ['idle', 'command', 'busy', 'error'])
})

test('createPromptBar：没有合法容器直接给出可操作错误', () => {
  assert.throws(() => createPromptBar(null), /\.bio-vprompt/)
  assert.throws(() => createPromptBar({}), /\.bio-vprompt/)
})

/* ────────────────────────────── idle ────────────────────────────── */

test('idle：整体隐藏并清空，不显示“选择构件…”；不改 host 预留的 48px/32px 定位', () => {
  const { host, bar } = mountBar()
  bar.idle()

  assert.equal(host.style.display, 'none', 'idle 必须整条隐藏，画布上方只留 HUD')
  assert.equal(host.dataset.state, 'idle')
  assert.equal(host.childNodes.length, 0)
  assert.equal(host.textContent, '')
  assert.ok(
    !host.textContent.includes('选择构件，或从功能区开始一个新命令'),
    '这句话不再出现在画布上方',
  )
  assert.equal(buttons(host).length, 0, 'idle 不应该有按钮')

  // 旧调用方仍可能传上下文文案：idle 只表示“收起”，不能把它又画出来。
  bar.idle('已选 2 个构件：可改截面 / 加荷载 / 删除')
  assert.equal(host.style.display, 'none')
  assert.equal(host.textContent, '')

  // 提示条只填内容：定位/高度还是视口写的那份（HUD 在 10px，提示条在 48px）。
  assert.match(host.style.cssText, /top:48px/)
  assert.match(host.style.cssText, /height:32px/)
  assert.equal(host.style.height, undefined, '提示条不得改写 host 高度')
  assert.equal(host.style.top, undefined, '提示条不得改写 host 定位')
})

/* ────────────────────────────── command ────────────────────────────── */

test('command：消息 + steps chip（完成的带 ✓，未完成的不带）+ options + 取消 Esc', () => {
  const { host, bar } = mountBar()
  const calls = []
  bar.command('指定构件起点（点击模型或捕捉点）', {
    steps: [
      { label: '起点', value: '0,0,3000' },
      { label: '方向', value: '+X', done: false },
    ],
    options: [
      { label: '截面 400×400 ▾', onSelect: () => calls.push('section') },
      { label: '正交锁', onSelect: () => calls.push('lock'), disabled: true, reason: '尚未加载模型' },
    ],
    cancel: () => calls.push('cancel'),
  })

  assert.equal(host.dataset.state, 'command')
  const text = host.textContent
  assert.ok(text.includes('指定构件起点（点击模型或捕捉点）'))
  assert.ok(text.includes('起点 0,0,3000 ✓'), '已完成步骤必须渲染成 label value ✓')
  assert.ok(!text.includes('方向 +X ✓'), '未完成步骤不能画 ✓')

  // 可点选项：点下去回调一次。
  buttonWith(host, '截面 400×400 ▾').dispatch('click')
  assert.deepEqual(calls, ['section'])

  // 禁用选项：不许回调，但必须说明原因（否则用户不知道为什么点不动）。
  const disabled = buttonWith(host, '正交锁')
  assert.equal(disabled.disabled, true)
  assert.equal(disabled.title, '尚未加载模型')
  disabled.dispatch('click')
  assert.deepEqual(calls, ['section'], 'disabled 的选项不得触发回调')

  // 取消 Esc：按需求 command 态始终给这个出口。
  buttonWith(host, '取消 Esc').dispatch('click')
  assert.deepEqual(calls, ['section', 'cancel'])
})

test('command：Esc 键盘等效于「取消 Esc」，且不会吃掉落给视口的 Esc', () => {
  const { document, bar } = mountBar()
  const calls = []
  bar.command('指定构件终点', { cancel: () => calls.push('cancel') })

  const event = document.dispatch('keydown', { key: 'Escape' })
  assert.deepEqual(calls, ['cancel'])
  assert.equal(event.defaultPrevented, undefined, 'Esc 不能 preventDefault：视口还要用它取消选中')

  // 非 Esc 的按键不受影响。
  document.dispatch('keydown', { key: 'Enter' })
  assert.deepEqual(calls, ['cancel'])
})

test('command：没有 cancel 回调时「取消 Esc」退化为收起提示条（不留死按钮）', () => {
  const { host, bar } = mountBar()
  bar.command('正在等一个暂时不会取消的命令')
  buttonWith(host, '取消 Esc').dispatch('click')
  assert.equal(host.style.display, 'none')
  assert.equal(host.childNodes.length, 0)
})

test('idle：即使调用方误传 cancel，Esc 也不该触发——idle 没有"当前命令"', () => {
  const { document, host, bar } = mountBar()
  const calls = []
  bar.set({ state: 'idle', message: '空闲上下文', cancel: () => calls.push('cancel') })
  document.dispatch('keydown', { key: 'Escape' })
  assert.deepEqual(calls, [])
  assert.equal(buttons(host).length, 0)
})

/* ────────────────────────────── busy ────────────────────────────── */

test('busy：求解进度一行；可取消时才给「取消」', () => {
  const { host, bar } = mountBar()
  bar.busy('正在求解…（第 2/5 工况）')
  assert.equal(host.dataset.state, 'busy')
  assert.ok(host.textContent.includes('正在求解…（第 2/5 工况）'))
  assert.equal(buttons(host).length, 0, '不可取消时不该出现「取消」')

  const calls = []
  bar.busy('正在生成结果…', { cancel: () => calls.push('cancel') })
  buttonWith(host, '取消').dispatch('click')
  assert.deepEqual(calls, ['cancel'])
})

/* ────────────────────────────── error ────────────────────────────── */

test('error：红色可操作错误 + 重试 / 取消，且用 alert 语气播报', () => {
  const { host, bar } = mountBar()
  const calls = []
  bar.error('求解失败：支座反力不平衡（第 3 号结点）', {
    retry: () => calls.push('retry'),
    cancel: () => calls.push('cancel'),
  })

  assert.equal(host.dataset.state, 'error')
  assert.equal(host.getAttribute('role'), 'alert')
  assert.equal(host.getAttribute('aria-live'), 'assertive')
  assert.ok(host.textContent.includes('求解失败：支座反力不平衡（第 3 号结点）'))

  buttonWith(host, '重试').dispatch('click')
  buttonWith(host, '取消').dispatch('click')
  assert.deepEqual(calls, ['retry', 'cancel'])
})

test('error：没给重试回调时不画「重试」，不能给用户一个点了没反应的按钮', () => {
  const { host, bar } = mountBar()
  bar.error('读取文档失败', { cancel: () => {} })
  assert.equal(buttons(host).filter((button) => button.textContent === '重试').length, 0)
  assert.equal(buttons(host).length, 1)
})

/* ────────────────────────────── set / 容错 / 生命周期 ────────────────────────────── */

test('set：四态切换都落到 host.dataset 与 aria 上', () => {
  const { host, bar } = mountBar()
  const seen = []
  for (const next of [
    { state: 'idle', message: '空闲' },
    { state: 'command', message: '命令', cancel: () => {} },
    { state: 'busy', message: '忙' },
    { state: 'error', message: '错', retry: () => {} },
  ]) {
    bar.set(next)
    seen.push(`${host.dataset.state}:${host.getAttribute('role')}`)
  }
  assert.deepEqual(seen, [
    'idle:status',
    'command:status',
    'busy:status',
    'error:alert',
  ])
  assert.equal(bar.state, 'error')
})

test('set：畸形输入不抛异常（坏 state 收成隐藏的 idle；非数组 steps / 缺 label 的 option）', () => {
  const { host, bar } = mountBar()
  bar.set({ state: 'weird', message: '', steps: 'oops', options: [null, 7, { label: '' }] })
  assert.equal(host.dataset.state, 'idle')
  assert.equal(host.style.display, 'none')
  assert.equal(host.textContent, '')

  bar.set(null)
  assert.equal(host.dataset.state, 'idle')
  assert.equal(host.style.display, 'none')

  bar.set({
    state: 'command',
    message: '带坏选项',
    steps: [null, { label: '', value: 'x' }, { label: '好步骤', value: 1 }],
    options: [{ label: '正常', onSelect: () => {} }],
  })
  assert.ok(host.textContent.includes('好步骤 1 ✓'))
  assert.equal(buttons(host).length, 2, '一个选项 + 取消 Esc')
})

test('clear：收起并清空 DOM，状态回 idle', () => {
  const { host, bar } = mountBar()
  bar.command('命令中', { cancel: () => {} })
  bar.clear()

  assert.equal(host.style.display, 'none')
  assert.equal(host.childNodes.length, 0)
  assert.equal(bar.state, 'idle')
  assert.equal(host.dataset.state, 'idle')
})

test('destroy：解绑 Esc、清空 DOM；销毁后所有方法都是安全的空操作', () => {
  const { document, host, bar } = mountBar()
  assert.equal(document.listenerCount('keydown'), 1, '创建时应挂一个 Esc 监听')
  const calls = []
  bar.command('命令中', { cancel: () => calls.push('cancel') })

  bar.destroy()
  assert.equal(document.listenerCount('keydown'), 0, 'destroy 必须解绑 document 监听')
  assert.equal(host.style.display, 'none')
  assert.equal(host.childNodes.length, 0)

  document.dispatch('keydown', { key: 'Escape' })
  assert.deepEqual(calls, [], '销毁后 Esc 不能再回调')
  // 销毁后再调用：不抛、也不重建内容。
  bar.idle('再显示')
  bar.command('再来一次')
  bar.set({ state: 'error', message: 'x' })
  assert.equal(host.childNodes.length, 0)
  assert.equal(host.style.display, 'none')
})

test('视口回执：一次性状态回执不再写常驻提示条（prompt.error 已清零）', () => {
  const source = readFileSync(new URL('./viewport.js', import.meta.url), 'utf8')
  // 需求 1：删除被拒 / 批量回滚 / 创建失败等回执走短暂 toast；提示条只保留
  // command / busy 这类"还要用户下一步"的状态。
  assert.doesNotMatch(source, /prompt\.error\(/, '视口不应再调用 prompt.error')
  // 用户原话点名的「节点仍被引用」场景，必须走 warn toast。
  assert.match(
    source,
    /showToast\(t\('struct\.viewport\.menu\.derived-node'\), 'warn'\)/,
    '被引用节点不能删的回执应走 warn toast',
  )
})
