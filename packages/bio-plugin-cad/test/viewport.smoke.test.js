/**
 * 视口面板的冒烟测试：用最小 DOM 桩验证"挂载 → 绘制 → 工具 → 撤销"整条链路。
 *
 * 这不是像素测试——它守的是**模块边界**：拆出 paint/tabs 之后，
 * 绘制需要的每个状态是否都确实传进去了。之前漏传 `pendingTarget`
 * 和 `view.scale` 时，图层监听器的 try/catch 会把 ReferenceError 吞掉，
 * 界面看起来只是"某块不画了"——这种错误普通单测抓不到。
 */
import assert from 'node:assert/strict'
import { test } from 'node:test'

const noop = () => {}

class Element {
  constructor(tag) {
    this.tagName = String(tag).toUpperCase()
    this.style = { cssText: '' }
    this.children = []
    this.dataset = {}
    this.classList = { toggle: noop, add: noop, remove: noop }
    this.id = ''
    this._text = ''
  }
  append(...nodes) { this.children.push(...nodes) }
  prepend(...nodes) { this.children.unshift(...nodes) }
  remove() {}
  addEventListener() {}
  removeEventListener() {}
  setPointerCapture() {}
  releasePointerCapture() {}
  hasPointerCapture() { return false }
  getBoundingClientRect() { return { left: 0, top: 0, width: 800, height: 600 } }
  getContext() { return contextStub }
  get textContent() { return this._text }
  set textContent(value) { this._text = value }
  get clientWidth() { return 800 }
  get clientHeight() { return 600 }
  set innerHTML(value) { this._html = value }
  querySelector() { return null }
  querySelectorAll() { return [] }
}

const contextStub = new Proxy(
  {},
  {
    get: (target, key) => (key in target ? target[key] : () => {}),
    set: (target, key, value) => ((target[key] = value), true),
  },
)

const DRAWING = {
  name: 'plan',
  title: '桩图纸',
  backend: 'stub',
  version: '1',
  format: 'dxf',
  layers: ['梁', '柱'],
  bbox: { minX: 0, minY: 0, maxX: 100, maxY: 100 },
  skipped: 0,
  entities: [
    { kind: 'line', layer: '梁', points: [0, 0, 100, 0] },
    { kind: 'line', layer: '梁', points: [100, 0, 100, 100] },
    { kind: 'circle', layer: '柱', points: [50, 50, 10] },
    { kind: 'arc', layer: '梁', points: [0, 0, 20, 0, 1.5] },
    { kind: 'polyline', layer: '梁', points: [0, 10, 30, 10, 30, 40] },
  ],
}

/** 视口派发到 window 的状态事件（外壳功能区靠它触发刷新）。 */
const stateEvents = []

function installDom() {
  stateEvents.length = 0
  globalThis.document = {
    createElement: (tag) => new Element(tag),
    getElementById: () => null,
    head: new Element('head'),
    body: new Element('body'),
    activeElement: null,
    addEventListener: noop,
    removeEventListener: noop,
  }
  globalThis.window = {
    addEventListener: noop,
    removeEventListener: noop,
    devicePixelRatio: 1,
    dispatchEvent: (event) => {
      stateEvents.push(event)
      return true
    },
    __draftViewportApi: undefined,
  }
  globalThis.ResizeObserver = class { observe() {} disconnect() {} }
  globalThis.CustomEvent = class { constructor(type, options) { this.type = type; this.detail = options?.detail } }
  globalThis.fetch = async (path) => {
    if (String(path).startsWith('/api/profile')) {
      return { ok: true, json: async () => ({ capabilities: { struct: false } }) }
    }
    if (String(path).startsWith('/api/draft?name=')) {
      return { ok: true, json: async () => DRAWING }
    }
    return { ok: false, status: 404, json: async () => ({}) }
  }
}

test('视口：挂载、绘制、工具与撤销整条链路不抛错', async () => {
  installDom()
  const errors = []
  const originalError = console.error
  console.error = (...args) => errors.push(args.join(' '))

  try {
    const { draftViewportPanel } = await import('../client/viewport.js')
    const container = new Element('div')
    const dispose = draftViewportPanel.mount(container)
    await new Promise((resolve) => setTimeout(resolve, 30))

    const api = globalThis.window.__draftViewportApi
    assert.ok(typeof dispose === 'function')
    assert.ok(api !== undefined && typeof api.addLine === 'function')
    assert.equal(api.editor.entities.length, 5, '桩图纸加载成功')

    // 绘制路径：line / circle / arc / polyline 都要画一遍
    api.fit()
    api.addLine(10, 10, 90, 90)
    assert.equal(api.editor.entities.length, 6)

    // 点序工具
    api.setTool('line')
    api.clickWorld([[10, 20], [80, 60]])
    assert.equal(api.editor.entities.length, 7)

    // 指针工具：修剪（返回统一的 Result）
    api.setTool('trim')
    const trimmed = api.trim(50, 0)
    assert.equal(trimmed.changed, true)
    assert.match(trimmed.message, /已修剪/)

    // 环形阵列：绕图纸中心生成副本
    api.selectByWorldRect(0, 0, 100, 100)
    const polar = api.arrayPolarSelection(4, 360, 50, 50)
    assert.ok(polar.length > 0, '环形阵列应生成副本')
    api.undo()

    // AutoCAD 习惯：空格/Enter 重复由键盘驱动；这里用 API 验证开关与全选
    assert.equal(api.state().snapEnabled, true)
    api.runCommand('cmd:osnap')
    assert.equal(api.state().snapEnabled, false, 'F3 关闭捕捉')
    api.runCommand('cmd:osnap')
    assert.equal(api.state().snapEnabled, true)
    api.runCommand('cmd:ortho')
    assert.equal(api.state().orthoEnabled, true, 'F8 打开正交')
    api.runCommand('cmd:ortho')
    api.runCommand('cmd:grid')
    assert.equal(api.state().gridEnabled, true, 'F7 打开栅格')

    const selectedAll = api.selectAll()
    assert.ok(selectedAll >= 1, 'Ctrl+A 全选')

    // 夹点：选中后应有蓝色方块，拖动前能预览新几何
    const grips = api.grips()
    assert.ok(grips.length >= 1, '选中后应显示夹点')
    const stretchGrip = grips.find((grip) => grip.role === 'stretch')
    assert.ok(stretchGrip !== undefined, '应有可拖拽的夹点')
    const preview = api.editor.gripPreview(stretchGrip, stretchGrip.x + 3, stretchGrip.y + 3)
    assert.ok(preview.length >= 1, '夹点预览返回新几何')

    // 框选与撤销
    const selection = api.selectByWorldRect(0, 0, 100, 100)
    assert.equal(selection.mode, 'window')
    assert.ok(selection.count >= 1)
    api.undo()
    api.undo()
    assert.equal(api.editor.entities.length, 6)

    // 绘制模块缺依赖时会被监听器的 try/catch 吞掉，这里显式检查
    assert.deepEqual(errors, [], `监听器不应报错：${errors.join(' | ')}`)
    dispose()
    assert.equal(globalThis.window.__draftViewportApi, undefined)
  } finally {
    console.error = originalError
  }
})

test('视口：外壳功能区入口（executeCommand/commandState）与状态事件', async () => {
  installDom()
  const { draftViewportPanel } = await import('../client/viewport.js')
  const dispose = draftViewportPanel.mount(new Element('div'))
  await new Promise((resolve) => setTimeout(resolve, 30))

  try {
    const api = globalThis.window.__draftViewportApi
    assert.equal(typeof api.executeCommand, 'function')
    assert.equal(typeof api.commandState, 'function')

    const initial = api.commandState()
    assert.equal(initial.ready, true)
    assert.equal(initial.tool, 'select')
    assert.ok(initial.entityCount > 0, '图纸装载后 state 看得到图元')
    assert.equal(initial.selected, 0)
    assert.equal(initial.canUndo, false)

    // 命令入口：执行、切换工具、未知 id 不抛错
    assert.equal(api.executeCommand('tool:line'), true)
    assert.equal(api.commandState().tool, 'line')
    assert.equal(api.executeCommand('nope:missing'), false, '未知命令返回 false，不抛错')
    api.executeCommand('tool:select')
    assert.equal(api.commandState().tool, 'select')

    // 开关状态进快照（外壳 checked 读它）
    api.executeCommand('cmd:osnap')
    assert.equal(api.commandState().snapEnabled, false)
    api.executeCommand('cmd:osnap')
    assert.equal(api.commandState().snapEnabled, true)

    // 撤销栈进快照（外壳 enabled 读它）
    api.addLine(0, 0, 10, 0)
    assert.equal(api.commandState().canUndo, true)
    api.executeCommand('cmd:undo')
    assert.equal(api.commandState().canUndo, false)
    assert.equal(api.commandState().canRedo, true)
    api.executeCommand('cmd:redo')
    assert.equal(api.commandState().canUndo, true)

    // 选择集进快照
    api.selectAll()
    assert.ok(api.commandState().selected > 0)
    assert.ok(api.commandState().selectedPolylines >= 0)

    // 每次状态变化都派发事件：外壳功能区不用轮询/切页签
    assert.ok(
      stateEvents.some((event) => event.type === 'bio:draft-state-change'),
      '状态变化要派发 bio:draft-state-change',
    )
    const beforeDispose = stateEvents.length
    dispose()
    assert.equal(globalThis.window.__draftViewportApi, undefined)
    assert.ok(stateEvents.length > beforeDispose, '卸载后要再派发一次（按钮变回"视口尚未就绪"）')
  } finally {
    dispose()
  }
})
