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

import { rectFromPoints, selectInRect } from '../client/selection.js'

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
    /** 交互测试要像真浏览器一样派发 pointer/key 事件。 */
    this._listeners = new Map()
  }
  append(...nodes) { this.children.push(...nodes) }
  prepend(...nodes) { this.children.unshift(...nodes) }
  remove() {}
  addEventListener(type, handler) {
    const listeners = this._listeners.get(type) ?? []
    listeners.push(handler)
    this._listeners.set(type, listeners)
  }
  removeEventListener(type, handler) {
    const listeners = this._listeners.get(type) ?? []
    this._listeners.set(type, listeners.filter((item) => item !== handler))
  }
  /** 测试桩：按注册顺序同步派发一个事件。 */
  dispatch(type, init = {}) {
    const listeners = this._listeners.get(type) ?? []
    for (const handler of [...listeners]) {
      handler({
        type,
        target: this,
        currentTarget: this,
        pointerId: 1,
        button: 0,
        shiftKey: false,
        clientX: 0,
        clientY: 0,
        preventDefault: noop,
        ...init,
      })
    }
  }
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
  // P325：图层颜色随图纸来（索引色 1 会显示成 #ff0000）
  layerColors: [{ name: '梁', rgb: '#ff0000', aci: 1 }],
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
/** 写盘请求体（P325：图层颜色要随保存写出）。 */
const savedBodies = []
/** 打开/参照请求体（P-DWG：层过滤/上限参数确实被发给服务端）。 */
const openBodies = []
const xrefBodies = []

function installDom() {
  stateEvents.length = 0
  savedBodies.length = 0
  openBodies.length = 0
  xrefBodies.length = 0
  // 动态输入偏好默认开启：清掉可能从其他用例漏进来的浏览器存储桩。
  delete globalThis.localStorage
  globalThis.document = {
    createElement: (tag) => new Element(tag),
    getElementById: () => null,
    head: new Element('head'),
    body: new Element('body'),
    activeElement: null,
    addEventListener: noop,
    removeEventListener: noop,
  }
  const windowListeners = new Map()
  globalThis.window = {
    addEventListener(type, handler) {
      const listeners = windowListeners.get(type) ?? []
      listeners.push(handler)
      windowListeners.set(type, listeners)
    },
    removeEventListener(type, handler) {
      const listeners = windowListeners.get(type) ?? []
      windowListeners.set(type, listeners.filter((item) => item !== handler))
    },
    devicePixelRatio: 1,
    dispatchEvent: (event) => {
      stateEvents.push(event)
      return true
    },
    __draftViewportApi: undefined,
  }
  /** 测试桩：向 window 派发键盘事件（Esc/Enter 的真实入口）。 */
  globalThis.__dispatchWindowKey = (key, init = {}) => {
    for (const handler of [...(windowListeners.get('keydown') ?? [])]) {
      handler({ key, target: null, preventDefault: noop, ...init })
    }
  }
  /** 测试桩：向 window 派发普通事件（命令坞输入回显等）。 */
  globalThis.__dispatchWindowEvent = (type, detail) => {
    for (const handler of [...(windowListeners.get(type) ?? [])]) {
      handler({ type, target: null, detail })
    }
  }
  globalThis.ResizeObserver = class { observe() {} disconnect() {} }
  globalThis.CustomEvent = class { constructor(type, options) { this.type = type; this.detail = options?.detail } }
  globalThis.fetch = async (path, options = {}) => {
    const url = String(path)
    const body = typeof options.body === 'string' ? JSON.parse(options.body) : {}
    if (url.startsWith('/api/profile')) {
      return { ok: true, json: async () => ({ capabilities: { struct: false } }) }
    }
    if (url.startsWith('/api/draft?name=')) {
      return { ok: true, json: async () => DRAWING }
    }
    if (url === '/api/draft/files') {
      return {
        ok: true,
        json: async () => ({
          dir: '/tmp/bio-test-drafts',
          dwgSidecar: { available: true, path: '/opt/bio/draft-sidecar' },
          files: [
            { name: 'xref.dxf', path: '/tmp/bio-test-drafts/xref.dxf', bytes: 256, mtime: '2026-01-01T00:00:00.000Z', format: 'dxf', readOnly: false },
            { name: 'drawing.dxf', path: '/tmp/bio-test-drafts/drawing.dxf', bytes: 512, mtime: '2026-01-01T00:00:00.000Z', format: 'dxf', readOnly: false },
            { name: 'big.dwg', path: '/tmp/bio-test-drafts/big.dwg', bytes: 218346050, mtime: '2026-01-01T00:00:00.000Z', format: 'dwg', readOnly: true },
          ],
        }),
      }
    }
    if (url === '/api/draft/xref') {
      xrefBodies.push(body)
      if (body.name === 'missing.dxf') {
        return {
          ok: false,
          status: 404,
          json: async () => ({
            error:
              '外部参照不存在：/tmp/bio-test-drafts/missing.dxf。请确认文件未被移动/删除，或把参照 DXF 放进图纸目录后重新附着。',
          }),
        }
      }
      if (body.name === 'big.dwg') {
        return {
          ok: true,
          json: async () => ({
            name: 'big.dwg',
            path: '/tmp/bio-test-drafts/big.dwg',
            mtime: '2026-01-01T00:00:00.000Z',
            format: 'dwg',
            readOnly: true,
            truncated: true,
            totalEntities: 3559845,
            emittedEntities: 197212,
            maxEntities: 200000,
            layersRequested: body.layers ?? [],
            layers: ['Part', '0'],
            skipped: 0,
            entities: [{ kind: 'line', layer: 'Part', points: [0, 0, 50, 50] }],
            blocks: [],
          }),
        }
      }
      return {
        ok: true,
        json: async () => ({
          name: body.name,
          path: `/tmp/bio-test-drafts/${body.name}`,
          mtime: '2026-01-01T00:00:00.000Z',
          format: 'dxf',
          readOnly: false,
          truncated: false,
          totalEntities: 1,
          emittedEntities: 1,
          layersRequested: body.layers ?? [],
          layers: ['0'],
          skipped: 0,
          entities: [{ kind: 'line', layer: '0', points: [0, 0, 50, 50] }],
        }),
      }
    }
    if (url === '/api/draft/open') {
      openBodies.push(body)
      if (body.name === 'missing.dxf') {
        return {
          ok: false,
          status: 404,
          json: async () => ({ error: '图纸不存在：/tmp/bio-test-drafts/missing.dxf。请放进图纸目录。' }),
        }
      }
      if (body.name === 'nosidecar.dwg') {
        return {
          ok: false,
          status: 503,
          json: async () => ({
            error:
              '打开 DWG 需要原生 draft-sidecar：未找到可执行文件（DRAFT_SIDECAR_BIN 与随包路径都没有）。不会回退到 wasm。',
            code: 'draft-sidecar-unavailable',
          }),
        }
      }
      if (body.name === 'big.dwg') {
        return {
          ok: true,
          json: async () => ({
            ...DRAWING,
            name: 'big.dwg',
            title: 'big.dwg',
            path: '/tmp/bio-test-drafts/big.dwg',
            format: 'dwg',
            fileFormat: 'dwg',
            readOnly: true,
            truncated: true,
            totalEntities: 3559845,
            emittedEntities: 197212,
            maxEntities: 200000,
            layersRequested: body.layers ?? [],
            notice: '文件 208 MB（较大）：将先按「200,000 个实体」打开，其余部分可在首屏后于后台补全全量索引（不阻塞界面）。',
            entities: [{ kind: 'line', layer: 'Part', points: [0, 0, 100, 0] }],
            blocks: [],
          }),
        }
      }
      return {
        ok: true,
        json: async () => ({
          ...DRAWING,
          name: body.name,
          title: body.name,
          path: `/tmp/bio-test-drafts/${body.name}`,
          entities: [{ kind: 'line', layer: '梁', points: [0, 0, 100, 0] }],
        }),
      }
    }
    if (url === '/api/draft/save-as' || url === '/api/draft/save-to') {
      savedBodies.push(body)
      return {
        ok: true,
        json: async () => ({
          name: body.name,
          path: `/tmp/bio-test-drafts/${body.name}`,
          bytes: 128,
        }),
      }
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


test('视口：布局/视口、外部参照、文件读写与命令栏逐步输入（P314）', async () => {
  installDom()
  const originalError = console.error
  const errors = []
  console.error = (...args) => errors.push(args.join(' '))
  const { draftViewportPanel } = await import('../client/viewport.js')
  const dispose = draftViewportPanel.mount(new Element('div'))
  await new Promise((resolve) => setTimeout(resolve, 30))
  try {
    const api = globalThis.window.__draftViewportApi
    assert.ok(api !== undefined)

    /* 命令栏：命令 → 坐标逐步输入 */
    const before = api.editor.entities.length
    assert.equal(api.runCommandLine('line').ok, true)
    assert.equal(api.commandPrompt().active, true, '绘图命令启动后应有逐步提示')
    assert.match(api.commandPrompt().text, /线段/)
    assert.equal(api.runCommandLine('10,10').ok, true)
    assert.equal(api.runCommandLine('@100,0').ok, true)
    assert.equal(api.editor.entities.length, before + 1, '两点输入后应落一条线')
    assert.equal(api.runCommandLine('').ok, true, '空回车 = 重复上一个命令/结束')

    /* 文字：点插入点 → 确认字高（Enter 默认）→ 确认角度（Enter 默认）→ 输入内容 */
    api.setTool('text')
    api.clickWorld([[0, 50]])
    assert.match(api.commandPrompt().text, /文字高度/)
    assert.equal(api.runCommandLine('').ok, true, '字高空回车使用默认值')
    assert.match(api.commandPrompt().text, /旋转角度/)
    assert.equal(api.runCommandLine('').ok, true, '角度空回车使用默认 0')
    assert.equal(api.runCommandLine('标高 3.000').ok, true)
    const textEntity = api.editor.entities.find((entity) => entity.kind === 'text')
    assert.equal(textEntity?.text, '标高 3.000')

    /* 线性标注：落成一个真实 DXF DIMENSION（P317），显示几何按需展开 */
    const beforeDim = api.editor.entities.length
    api.setTool('dimLinear')
    api.clickWorld([
      [0, 0],
      [100, 0],
      [50, 40],
    ])
    assert.equal(api.editor.entities.length, beforeDim + 1, '线性标注应落成一个 dimension 图元')
    const dimension = api.editor.entities.at(-1)
    assert.equal(dimension.kind, 'dimension')
    assert.equal(dimension.dimType, 'linear')
    assert.equal(dimension.text, undefined, '无文字替代：文字由样式精度现算')
    assert.equal(dimension.measurement, 100)
    assert.deepEqual(dimension.points3d, [0, 0, 0, 100, 0, 0, 50, 40, 0])

    /* 图层：新建 → 当前层 → 可见性 */
    assert.equal(api.createLayer('测试层').ok, true)
    assert.equal(api.layers().currentLayer, '测试层')
    assert.equal(api.setLayerVisible('测试层', false).ok, true)
    assert.equal(
      api.layers().layers.find((layer) => layer.name === '测试层')?.visible,
      false,
    )
    api.setLayerVisible('测试层', true)

    /* P325：图层颜色是文档数据 —— 打开时读入、改色写文档、保存随图纸写出 */
    assert.equal(
      api.layers().layers.find((layer) => layer.name === '梁')?.color,
      '#ff0000',
      '打开图纸时图层颜色来自文档',
    )
    assert.equal(api.setLayerColor('梁', '#00FF00').ok, true)
    assert.equal(
      api.layers().layers.find((layer) => layer.name === '梁')?.color,
      '#00ff00',
      '改色后图层快照读回归一化的小写颜色',
    )
    assert.equal(api.setLayerColor('梁', 'red').ok, false, '非法颜色被拒绝并给原因')
    const savedAs = await api.saveFileAs('colored.dxf')
    assert.equal(savedAs.ok, true)
    const savedBeam = savedBodies.at(-1)?.layerColors?.find((entry) => entry.name === '梁')
    assert.deepEqual(savedBeam, { name: '梁', rgb: '#00ff00' }, '保存载荷带图层颜色（新色无索引色）')

    /* 阶段 2：图纸单位是文档数据 —— 改单位后保存载荷带 insunits，且图元坐标不变 */
    const pointsBeforeUnits = api.editor.entities.map((entity) => [...entity.points])
    api.editor.setUnits(4)
    assert.equal(api.editor.insunits, 4)
    const savedUnits = await api.saveFileAs('units.dxf')
    assert.equal(savedUnits.ok, true)
    assert.equal(savedBodies.at(-1)?.insunits, 4, '保存载荷带图纸单位（DXF $INSUNITS）')
    assert.deepEqual(
      api.editor.entities.map((entity) => [...entity.points]),
      pointsBeforeUnits,
      '改单位不缩放任何图元',
    )

    /* 布局：新建布局 → 自带视口 → 增/改/删视口 → 切回模型 */
    const created = api.createLayout('布局A')
    assert.equal(created.ok, true)
    const layoutState = api.layoutState()
    assert.notEqual(layoutState.space, 'model')
    assert.equal(layoutState.layout.name, '布局A')
    assert.equal(layoutState.layout.viewports.length, 1, '新布局自带一个视口')
    assert.equal(api.createViewport().ok, true)
    assert.equal(api.layoutState().layout.viewports.length, 2)
    const second = api.layoutState().layout.viewports[1]
    assert.equal(api.updateViewport(second.id, { width: 200, scaleText: '1:100' }).ok, true)
    const updated = api.layoutState().layout.viewports.find((item) => item.id === second.id)
    assert.equal(Math.round(updated.width), 200)
    assert.equal(updated.scaleLabel, '1:100')
    assert.equal(api.deleteViewport(second.id).ok, true)
    assert.equal(api.layoutState().layout.viewports.length, 1)
    assert.equal(api.setSpace('model').ok, true)
    assert.equal(api.commandState().space, 'model')
    assert.equal(api.deleteLayout(layoutState.layout.id).ok, true)
    assert.equal(api.layoutState().layouts.length, 0)

    /* 外部参照：真实读取（mock 服务端）→ 卸载 → 重载 → 绑定 */
    const attach = await api.attachXref('xref.dxf')
    assert.equal(attach.ok, true)
    assert.equal(api.xrefs().length, 1)
    assert.equal(api.xrefs()[0].entityCount, 1)
    assert.equal(api.setXrefVisible('xref.dxf', false).ok, true)
    assert.equal(api.xrefs()[0].visible, false)
    const reload = await api.reloadXref('xref.dxf')
    assert.equal(reload.ok, true)
    const beforeBind = api.editor.entities.length
    assert.equal(api.bindXref('xref.dxf').ok, true)
    assert.equal(api.xrefs().length, 0)
    assert.equal(api.editor.entities.length, beforeBind + 1, '绑定后参照变成普通图元')

    /* 缺失参照：可操作错误（含路径与处理建议） */
    const missing = await api.attachXref('missing.dxf')
    assert.equal(missing.ok, false)
    assert.match(missing.message, /外部参照不存在.*重新附着/s)

    /* 文件：另存为真实路径 → 保存 → 打开 → 失败提示 */
    const saveAs = await api.saveFileAs('drawing.dxf')
    assert.equal(saveAs.ok, true)
    assert.match(saveAs.path, /drawing\.dxf$/)
    assert.equal(api.commandState().fileName, 'drawing.dxf')
    const saved = await api.saveFile()
    assert.equal(saved.ok, true)
    const opened = await api.openFile('drawing.dxf')
    assert.equal(opened.ok, true)
    assert.equal(api.commandState().fileName, 'drawing.dxf')
    const openFailed = await api.openFile('missing.dxf')
    assert.equal(openFailed.ok, false)
    assert.match(openFailed.message, /图纸不存在/)

    /* 状态栏入口的写入方法（显式设值） */
    api.setSnapEnabled(false)
    assert.equal(api.commandState().snapEnabled, false)
    api.setSnapOption('nearest', true)
    assert.equal(api.commandState().snapOptions.nearest, true)
    api.setOrtho(true)
    assert.equal(api.commandState().orthoEnabled, true)
    api.setGrid(false)
    assert.equal(api.commandState().gridEnabled, false)

    assert.deepEqual(errors, [], `不应有监听器错误：${errors.join(' | ')}`)
  } finally {
    console.error = originalError
    dispose()
  }
})

test('视口：DWG 默认截断 / 层过滤 / DWG 外部参照（P-DWG）', async () => {
  installDom()
  const originalError = console.error
  const errors = []
  console.error = (...args) => errors.push(args.join(' '))
  const { draftViewportPanel } = await import('../client/viewport.js')
  const dispose = draftViewportPanel.mount(new Element('div'))
  await new Promise((resolve) => setTimeout(resolve, 30))
  try {
    const api = globalThis.window.__draftViewportApi
    assert.ok(api !== undefined)

    /* 默认打开：20 万实体策略由服务端执行，客户端把截断事实带进会话状态 */
    const opened = await api.openFile('big.dwg')
    assert.equal(opened.ok, true, opened.message)
    assert.equal(opened.format, 'dwg')
    assert.equal(opened.readOnly, true)
    assert.equal(opened.truncated, true)
    assert.equal(opened.totalEntities, 3559845)
    assert.match(opened.message, /已截断显示 197,212 \/ 3,559,845/)
    assert.match(opened.message, /后台补全全量索引/)
    assert.deepEqual(openBodies.at(-1), { name: 'big.dwg' }, '默认不传 layers/上限')

    const state = api.commandState()
    assert.equal(state.loadState.format, 'dwg')
    assert.equal(state.loadState.readOnly, true)
    assert.equal(state.loadState.truncated, true)
    assert.equal(state.loadState.totalEntities, 3559845)
    assert.equal(state.loadState.emittedEntities, 197212)
    assert.equal(state.loadState.maxEntities, 200000)

    /* 按图层打开：层名以数组传给服务端（不是逗号字符串） */
    const layered = await api.openFile('big.dwg', { layers: ['Part', '0'] })
    assert.equal(layered.ok, true)
    assert.deepEqual(openBodies.at(-1), { name: 'big.dwg', layers: ['Part', '0'] })
    assert.deepEqual(api.commandState().loadState.layersRequested, ['Part', '0'])

    /* maxEntities=0（全量）也要原样透传；boolean 只传 true */
    await api.openFile('big.dwg', { maxEntities: 0, backgroundFullIndex: true })
    assert.deepEqual(openBodies.at(-1), {
      name: 'big.dwg',
      maxEntities: 0,
      backgroundFullIndex: true,
    })

    /* DWG 外部参照：格式/只读/截断进 xrefs()，重载沿用层过滤 */
    const attached = await api.attachXref('big.dwg', { layers: ['Part'] })
    assert.equal(attached.ok, true, attached.message)
    assert.match(attached.message, /已截断/)
    assert.deepEqual(xrefBodies.at(-1), { name: 'big.dwg', layers: ['Part'] })
    const ref = api.xrefs()[0]
    assert.equal(ref.format, 'dwg')
    assert.equal(ref.readOnly, true)
    assert.equal(ref.truncated, true)
    assert.equal(ref.totalEntities, 3559845)
    assert.equal(ref.entityCount, 1)
    assert.deepEqual(ref.layersRequested, ['Part'])

    const reloaded = await api.reloadXref('big.dwg')
    assert.equal(reloaded.ok, true)
    assert.deepEqual(xrefBodies.at(-1), { name: 'big.dwg', layers: ['Part'] })

    /* 缺 sidecar：错误原文透出，不回退（消息含 DRAFT_SIDECAR_BIN） */
    const unavailable = await api.openFile('nosidecar.dwg')
    assert.equal(unavailable.ok, false)
    assert.match(unavailable.message, /draft-sidecar/)
    assert.match(unavailable.message, /DRAFT_SIDECAR_BIN/)
    assert.match(unavailable.message, /不会回退到 wasm/)
    assert.equal(api.commandState().loadState.format, 'dwg', '失败不破坏已打开的图纸')

    assert.deepEqual(errors, [], `不应有监听器错误：${errors.join(' | ')}`)
  } finally {
    console.error = originalError
    dispose()
  }
})

/* ── 点击-点击框选 / 十字光标（AutoCAD 交互） ───────────────── */

/** 挂载一个视口；调用方负责 dispose()。 */
async function mountViewport() {
  installDom()
  const { draftViewportPanel } = await import('../client/viewport.js')
  const dispose = draftViewportPanel.mount(new Element('div'))
  // 首屏图纸是异步 fetch + applyLoadedDrawing（与既有测试同一等待口径）。
  await new Promise((resolve) => setTimeout(resolve, 30))
  const api = globalThis.window.__draftViewportApi
  assert.ok(api !== undefined, '视口 API 应已就绪')
  return { api, dispose }
}

/** 在画布上派发 pointer 事件（client 坐标 = 世界→屏幕结果）。 */
function pointer(api, type, at, init = {}) {
  api.canvasElement().dispatch(type, { clientX: at.x, clientY: at.y, ...init })
}

/** 一次真实点击：pointerdown + pointerup。 */
function clickAt(api, at, init = {}) {
  pointer(api, 'pointerdown', at, init)
  pointer(api, 'pointerup', at, init)
}

test('视口：点击-点击框选——首次点击不完成，移动只更新，第二次完成窗口/交叉', async () => {
  const { api, dispose } = await mountViewport()
  try {
    api.fit()
    api.editor.clearSelection()
    api.refresh()

    // 窗口（左→右）：第一次点击只设起点，pointerup 也不能完成。
    const windowStart = api.worldToScreen(-5, 105)
    const windowEnd = api.worldToScreen(105, -5)
    clickAt(api, windowStart)
    assert.equal(api.selectionState().pending, true, '第一次点击进入框选待定')
    assert.equal(api.state().selected, 0, '第一次点击不完成选择')
    assert.equal(api.commandPrompt().active, true)
    assert.match(api.commandPrompt().text, /指定对角点/)

    pointer(api, 'pointermove', windowEnd)
    assert.equal(api.selectionState().pending, true, '移动不完成选择')
    assert.equal(api.state().selected, 0)
    assert.ok(api.selectionState().box !== null, '移动应更新橡皮筋矩形')
    assert.equal(api.selectionState().mode, 'window', '左→右是窗口')

    const expectedWindow = selectInRect(
      api.editor.visibleEntities(),
      rectFromPoints(-5, 105, 105, -5),
      'window',
    )
    clickAt(api, windowEnd)
    assert.equal(api.selectionState().pending, false, '第二次点击结束待定')
    assert.equal(api.selectionState().box, null, '完成后橡皮筋清掉')
    assert.equal(api.commandPrompt().active, false, '完成后提示清除')
    assert.equal(api.state().selected, expectedWindow.length)
    assert.ok(api.state().selected >= 1)

    // 交叉（右→左）：绿框，选中碰到/穿过的图元。
    api.editor.clearSelection()
    api.refresh()
    const crossingStart = api.worldToScreen(105, -5)
    const crossingEnd = api.worldToScreen(95, 5)
    clickAt(api, crossingStart)
    assert.equal(api.selectionState().pending, true)
    pointer(api, 'pointermove', crossingEnd)
    assert.equal(api.selectionState().mode, 'crossing', '右→左是交叉')
    const expectedCrossing = selectInRect(
      api.editor.visibleEntities(),
      rectFromPoints(105, -5, 95, 5),
      'crossing',
    )
    assert.ok(expectedCrossing.length >= 1, '交叉框应碰到图元')
    clickAt(api, crossingEnd)
    assert.equal(api.state().selected, expectedCrossing.length)

    // Enter 也能完成（可访问性快捷键）：用当前指针位置作对角点。
    api.editor.clearSelection()
    api.refresh()
    clickAt(api, windowStart)
    pointer(api, 'pointermove', windowEnd)
    globalThis.__dispatchWindowKey('Enter')
    assert.equal(api.selectionState().pending, false, 'Enter 完成框选')
    assert.ok(api.state().selected >= 1)
  } finally {
    dispose()
  }
})

test('视口：空白两次同点清空选择；Esc 取消框选保留选择集', async () => {
  const { api, dispose } = await mountViewport()
  try {
    api.fit()
    api.selectAll()
    const before = api.state().selected
    assert.ok(before > 0)

    // 空白处两次同点 = 单击空白：AutoCAD 清空选择。
    const empty = api.worldToScreen(105, 105)
    clickAt(api, empty)
    assert.equal(api.selectionState().pending, true, '第一次空白点击进入待定')
    assert.equal(api.state().selected, before, '待定期间不动选择集')
    clickAt(api, empty)
    assert.equal(api.selectionState().pending, false)
    assert.equal(api.state().selected, 0, '同点第二次点击清空选择')
    assert.equal(api.commandPrompt().active, false)

    // Esc 取消：只清橡皮筋/提示，不清选择集。
    api.editor.clearSelection()
    api.editor.select(api.editor.entities[0]?.id ?? null)
    const selectedBeforeEscape = api.state().selected
    clickAt(api, empty)
    assert.equal(api.selectionState().pending, true)
    globalThis.__dispatchWindowKey('Escape')
    assert.equal(api.selectionState().pending, false, 'Esc 取消框选')
    assert.equal(api.selectionState().box, null)
    assert.equal(api.state().selected, selectedBeforeEscape, 'Esc 不清空已有选择')
    assert.equal(api.commandPrompt().active, false, 'Esc 后提示清除')

    // 右键同样取消框选（不弹快捷菜单、不动选择集）。
    clickAt(api, empty)
    assert.equal(api.selectionState().pending, true)
    pointer(api, 'pointerdown', { x: 400, y: 300 }, { button: 2 })
    assert.equal(api.selectionState().pending, false, '右键取消框选')
    assert.equal(api.selectionState().box, null)
    assert.equal(api.state().selected, selectedBeforeEscape, '右键取消不清空选择')
    assert.equal(api.commandPrompt().active, false)
  } finally {
    dispose()
  }
})

test('视口：命中图元单击直接选中、Shift 加选，拖拽平移不受影响', async () => {
  const { api, dispose } = await mountViewport()
  try {
    api.fit()
    api.editor.clearSelection()
    api.refresh()

    // 命中底部线中点：单击直接选中，不进入框选待定。
    clickAt(api, api.worldToScreen(50, 0))
    assert.equal(api.selectionState().pending, false, '命中图元不进入框选')
    assert.equal(api.state().selected, 1)

    // Shift + 点圆的象限点：加选。
    clickAt(api, api.worldToScreen(60, 50), { shiftKey: true })
    assert.equal(api.state().selected, 2, 'Shift 加选仍工作')

    // 中键拖拽平移：视图偏移变化，不改变选择集。
    //
    // 中键「350ms 内二次按下 = 双击 → 缩放到全图」是跨事件的模块内状态，而本例整段
    // 只跑 ~30ms、后面还有第二次中键拖拽：不隔开判定窗口时，前一次（甚至上一个用例
    // 留下的）中键按下一进入双击分支就变成 fit()，平移断言自然失败。CI 上稳定命中、
    // 本机因耗时更长而躲开——先等过判定窗口再开始测平移。
    await new Promise((resolve) => setTimeout(resolve, 400))
    const beforePan = api.viewInfo().view
    const selectedBeforePan = api.state().selected
    pointer(api, 'pointerdown', { x: 400, y: 300 }, { button: 1 })
    pointer(api, 'pointermove', { x: 460, y: 340 }, { button: 1 })
    pointer(api, 'pointerup', { x: 460, y: 340 }, { button: 1 })
    const afterPan = api.viewInfo().view
    // 失败时把前后值与缩放一起带出来：这条在 CI 上偶发失败（本地稳定通过），
    // 没有数值就没法判断是「没进入平移分支」还是「平移量被吸收」。
    const panDetail =
      `before=(${beforePan.offsetX}, ${beforePan.offsetY}) ` +
      `after=(${afterPan.offsetX}, ${afterPan.offsetY}) ` +
      `scale=${beforePan.scale}`
    assert.notEqual(afterPan.offsetX, beforePan.offsetX, `中键拖拽应平移视图；${panDetail}`)
    assert.notEqual(afterPan.offsetY, beforePan.offsetY, `中键拖拽应纵向平移；${panDetail}`)
    assert.equal(api.state().selected, selectedBeforePan, '平移不改选择集')

    // 框选待定期间中键平移仍然优先：不把 pan 位移当成对角点。
    // 同样先隔开 350ms 的中键双击判定窗口，否则这次会被判成双击 → fit()。
    await new Promise((resolve) => setTimeout(resolve, 400))
    api.editor.clearSelection()
    api.refresh()
    const emptyCorner = api.worldToScreen(14000, 11000)
    clickAt(api, emptyCorner)
    assert.equal(api.selectionState().pending, true, '空白点进入框选待定')
    const beforePendingPan = api.viewInfo().view
    pointer(api, 'pointerdown', { x: 400, y: 300 }, { button: 1 })
    pointer(api, 'pointermove', { x: 430, y: 320 }, { button: 1 })
    pointer(api, 'pointerup', { x: 430, y: 320 }, { button: 1 })
    const afterPendingPan = api.viewInfo().view
    assert.notEqual(afterPendingPan.offsetX, beforePendingPan.offsetX, '待定期间中键平移生效')
    assert.equal(api.selectionState().pending, true, '平移不结束框选待定')
    globalThis.__dispatchWindowKey('Escape')
    assert.equal(api.selectionState().pending, false)
  } finally {
    dispose()
  }
})

test('视口：十字光标覆盖层随指针显示/隐藏，不拦截点击', async () => {
  const { api, dispose } = await mountViewport()
  try {
    const canvas = api.canvasElement()
    const overlay = api.crosshairElement()
    assert.equal(overlay.dataset.role, 'cad-crosshair')
    assert.match(overlay.style.cssText, /pointer-events:none/, '覆盖层不能拦截点击')
    assert.match(canvas.style.cssText, /cursor:none/, '画布隐藏系统指针')
    assert.equal(api.selectionState().crosshair.visible, false, '初始不在画布内')

    // 进入画布：显示并跟手。
    pointer(api, 'pointerenter', { x: 200, y: 180 })
    assert.equal(api.selectionState().crosshair.visible, true)
    assert.equal(overlay.style.display, 'block')
    pointer(api, 'pointermove', { x: 240, y: 210 })
    assert.equal(api.selectionState().crosshair.x, 240)
    assert.equal(api.selectionState().crosshair.y, 210)

    // 离开画布：隐藏。
    pointer(api, 'pointerleave', { x: 240, y: 210 })
    assert.equal(api.selectionState().crosshair.visible, false)
    assert.equal(overlay.style.display, 'none')
  } finally {
    dispose()
  }
})

test('视口 M1/M2 命令行端到端：极坐标/直接距离/子选项/Verb-Noun/OFFSET', async () => {
  const { api, dispose } = await mountViewport()
  try {
    // 1. 多段线 + 放弃上一点(U) + 闭合(C)
    const beforePl = api.editor.entities.length
    assert.equal(api.runCommandLine('pl').ok, true)
    api.runCommandLine('0,0')
    api.runCommandLine('100,0')
    api.runCommandLine('100,50')
    assert.equal(api.commandPrompt().chips.some((c) => c.value === 'c'), true)
    assert.equal(api.runCommandLine('u').ok, true)
    api.runCommandLine('50,80')
    assert.equal(api.runCommandLine('c').ok, true)
    assert.equal(api.editor.entities.length, beforePl + 1)
    const createdPl = api.editor.entities[api.editor.entities.length - 1]
    assert.equal(createdPl.kind, 'polyline')
    assert.deepEqual(createdPl.points, [0, 0, 100, 0, 50, 80, 0, 0])

    // 2. 圆 [D] 直径 + 直接数值
    assert.equal(api.runCommandLine('c').ok, true)
    api.runCommandLine('10,20')
    assert.equal(api.runCommandLine('d').ok, true)
    assert.equal(api.runCommandLine('40').ok, true)
    const createdCircle = api.editor.entities[api.editor.entities.length - 1]
    assert.equal(createdCircle.kind, 'circle')
    assert.deepEqual(createdCircle.points, [10, 20, 20])

    // 3. 直线直接距离输入 + 极坐标
    assert.equal(api.runCommandLine('l').ok, true)
    api.runCommandLine('0,0')
    assert.equal(api.runCommandLine('500').ok, true)
    const lineDirect = api.editor.entities[api.editor.entities.length - 1]
    assert.deepEqual(lineDirect.points, [0, 0, 500, 0])

    assert.equal(api.runCommandLine('l').ok, true)
    api.runCommandLine('10,10')
    assert.equal(api.runCommandLine('@100<90').ok, true)
    const linePolar = api.editor.entities[api.editor.entities.length - 1]
    assert.ok(Math.abs(linePolar.points[2] - 10) < 1e-6 && Math.abs(linePolar.points[3] - 110) < 1e-6)

    // 4. Verb-Noun：无预选启动 MOVE → 选中第一条线 → Enter → 0,0 → 20,0
    api.editor.clearSelection()
    const targetId = api.editor.entities[0].id
    assert.equal(api.runCommandLine('m').ok, true)
    assert.match(api.commandPrompt().text, /选择对象/)
    api.editor.select(targetId)
    assert.equal(api.runCommandLine('').ok, true)
    assert.match(api.commandPrompt().text, /指定基点/)
    api.runCommandLine('0,0')
    assert.equal(api.runCommandLine('20,0').ok, true)
    assert.equal(api.editor.entities[0].points[0], 20)

    // 5. OFFSET 命令行距离 + 点击偏移
    const countBeforeOffset = api.editor.entities.length
    assert.equal(api.runCommandLine('o').ok, true)
    assert.equal(api.runCommandLine('15').ok, true)
    api.clickWorld([[40, 0], [40, 20]])
    assert.equal(api.editor.entities.length, countBeforeOffset + 1)
    assert.equal(api.runCommandLine('').ok, true)
    assert.equal(api.commandPrompt().active, false)
  } finally {
    dispose()
  }
})

test('视口 ADR-0068 M2：SC 参照长度命令栏端到端（预选 → 基点 → r → 两长度）', async () => {
  const { api, dispose } = await mountViewport()
  try {
    const line = api.editor.entities.find((entity) => entity.kind === 'line')
    assert.ok(line !== undefined)
    const base = `${line.points[0]},${line.points[1]}`

    // 预选对象后 SC 直接进入基点；factor 阶段同时给出 复制(C)/参照(R)。
    api.editor.clearSelection()
    api.editor.select(line.id)
    api.refresh()
    assert.equal(api.runCommandLine('sc').ok, true)
    assert.match(api.commandPrompt().text, /指定基点/)
    assert.equal(api.runCommandLine(base).ok, true)
    assert.equal(api.commandPrompt().step, 'factor')
    assert.deepEqual(api.commandPrompt().toolOptions, ['c', 'r'])
    const labels = api.commandPrompt().chips.map((chip) => chip.label)
    assert.ok(labels.includes('复制(C)'))
    assert.ok(labels.includes('参照(R)'))

    // R → 参照长度 → 新长度；非法值和 Enter 都停留在当前步骤。
    assert.equal(api.runCommandLine('r').ok, true)
    assert.equal(api.commandPrompt().step, 'referenceLength')
    assert.match(api.commandPrompt().text, /参照长度/)
    assert.equal(api.runCommandLine('0').ok, true)
    assert.equal(api.commandPrompt().step, 'referenceLength', '0 不是有效参照长度')
    assert.equal(api.runCommandLine('').ok, true)
    assert.equal(api.commandPrompt().active, true, 'Enter 不应取消整个会话')
    assert.equal(api.commandPrompt().step, 'referenceLength')
    assert.deepEqual(api.editor.entities.find((e) => e.id === line.id)?.points, line.points)

    assert.equal(api.runCommandLine('50').ok, true)
    assert.equal(api.commandPrompt().step, 'newLength')
    assert.match(api.commandPrompt().text, /新长度/)
    assert.equal(api.runCommandLine('').ok, true)
    assert.equal(api.commandPrompt().step, 'newLength')
    assert.equal(api.runCommandLine('150').ok, true)
    assert.equal(api.commandPrompt().active, false)
    assert.equal(api.state().selected, 1)
    assert.deepEqual(
      api.editor.entities.find((e) => e.id === line.id)?.points,
      [0, 0, 300, 0],
      '150 / 50 = ×3',
    )

    // 先按 C 再按 R，复制模式应保留到最终缩放。
    api.editor.select(line.id)
    api.refresh()
    const beforeCopy = api.editor.entities.length
    assert.equal(api.runCommandLine('sc').ok, true)
    api.runCommandLine(base)
    assert.equal(api.runCommandLine('c').ok, true)
    assert.equal(api.commandPrompt().chips.find((chip) => chip.value === 'c')?.active, true)
    assert.equal(api.runCommandLine('r').ok, true)
    api.runCommandLine('10')
    assert.equal(api.runCommandLine('20').ok, true)
    assert.equal(api.editor.entities.length, beforeCopy + 1, 'C 复制后应保留原对象并新增副本')
    assert.equal(api.editor.entities.find((e) => e.id === line.id)?.points[2], 300)
    assert.ok(
      api.editor.entities.some(
        (entity) => entity.id !== line.id && entity.kind === 'line' && entity.points[2] === 600,
      ),
      '副本按 ×2 缩放',
    )

    // 参考流程中 Esc：取消命令，不缩放也不删除原对象。
    api.editor.select(line.id)
    api.refresh()
    const beforeEsc = api.editor.entities.length
    const beforeEscPoints = [...line.points]
    assert.equal(api.runCommandLine('sc').ok, true)
    api.runCommandLine(base)
    assert.equal(api.runCommandLine('r').ok, true)
    assert.equal(api.runCommandLine('100').ok, true)
    globalThis.__dispatchWindowKey('Escape')
    assert.equal(api.commandPrompt().active, false)
    assert.equal(api.editor.entities.length, beforeEsc)
    assert.deepEqual(api.editor.entities.find((e) => e.id === line.id)?.points, beforeEscPoints)
  } finally {
    dispose()
  }
})

test('视口 ADR-0068 M2 余项：ERASE / EXPLODE Verb-Noun 与 ARRAY 命令行分支', async () => {
  const { api, dispose } = await mountViewport()
  try {
    // ERASE：无预选进入"选择对象"；空 Enter 与 Esc 都不能删除。
    api.editor.clearSelection()
    api.refresh()
    const totalBefore = api.editor.entities.length
    assert.equal(api.runCommandLine('e').ok, true)
    assert.match(api.commandPrompt().text, /选择对象/)
    assert.equal(api.runCommandLine('').ok, true)
    assert.equal(api.editor.entities.length, totalBefore, '无选中 Enter 不能删除')
    assert.match(api.commandPrompt().text, /选择对象/)
    api.editor.select(api.editor.entities[0].id)
    globalThis.__dispatchWindowKey('Escape')
    assert.equal(api.editor.entities.length, totalBefore, 'Esc 取消不误删')
    assert.equal(api.commandPrompt().active, false)

    // ERASE：选中后 Enter 确认删除。
    api.editor.clearSelection()
    api.refresh()
    const eraseTarget = api.editor.entities[0].id
    const beforeErase = api.editor.entities.length
    api.runCommandLine('e')
    api.editor.select(eraseTarget)
    assert.equal(api.runCommandLine('').ok, true)
    assert.equal(api.editor.entities.length, beforeErase - 1)
    assert.equal(api.editor.entities.some((entity) => entity.id === eraseTarget), false)

    // EXPLODE：无预选进入选集；空 Enter 不炸。
    api.editor.clearSelection()
    api.refresh()
    api.runCommandLine('x')
    assert.match(api.commandPrompt().text, /选择对象/)
    api.runCommandLine('')
    assert.match(api.commandPrompt().text, /选择对象/)
    const countBeforeEmptyExplode = api.editor.entities.length
    globalThis.__dispatchWindowKey('Escape')
    assert.equal(api.editor.entities.length, countBeforeEmptyExplode, 'Esc 取消不误炸')

    // EXPLODE：已有预选直接炸开多段线（跳选集）。
    api.editor.clearSelection()
    const polyline = api.editor.entities.find((entity) => entity.kind === 'polyline')
    assert.ok(polyline !== undefined)
    api.editor.select(polyline.id)
    const beforeExplode = api.editor.entities.length
    assert.equal(api.runCommandLine('x').ok, true)
    assert.equal(api.editor.entities.length, beforeExplode + 1)
    assert.equal(
      api.editor.entities.some((entity) => entity.id === polyline.id && entity.kind === 'polyline'),
      false,
    )
    assert.equal(api.commandPrompt().active, false)

    // ARRAY（矩形）：无预选选集 → Enter → 选择类型 R → 行列/间距逐步输入。
    api.editor.clearSelection()
    api.refresh()
    const arrayTarget = api.editor.entities.find((entity) => entity.kind === 'line')
    api.runCommandLine('ar')
    assert.match(api.commandPrompt().text, /选择对象/)
    api.editor.select(arrayTarget.id)
    api.runCommandLine('')
    assert.match(api.commandPrompt().text, /选择阵列类型/)
    assert.deepEqual(api.commandPrompt().toolOptions, ['r', 'p'])
    api.runCommandLine('r')
    assert.match(api.commandPrompt().text, /行数/)
    assert.equal(api.runCommandLine('0').ok, true)
    assert.match(api.commandPrompt().text, /行数/, '非法行数留在当前步骤')
    api.runCommandLine('2')
    api.runCommandLine('3')
    api.runCommandLine('100')
    const beforeArray = api.editor.entities.length
    api.runCommandLine('50')
    assert.equal(api.editor.entities.length, beforeArray + 5)
    assert.equal(api.commandPrompt().active, false)

    // ARRAY（环形）：类型 P → 中心 → 数量 → 总张角。
    api.editor.clearSelection()
    api.refresh()
    const polarTarget = api.editor.entities.find((entity) => entity.kind === 'line')
    api.runCommandLine('ar')
    api.editor.select(polarTarget.id)
    api.runCommandLine('')
    api.runCommandLine('p')
    assert.match(api.commandPrompt().text, /中心点/)
    api.runCommandLine('50,50')
    assert.match(api.commandPrompt().text, /项目数/)
    api.runCommandLine('3')
    assert.match(api.commandPrompt().text, /总张角/)
    const beforePolar = api.editor.entities.length
    api.runCommandLine('180')
    assert.equal(api.editor.entities.length, beforePolar + 2)
    assert.equal(api.commandPrompt().active, false)

    // 旧入口仍按即时命令工作（功能区/右键/Delete 走 cmd:*）。
    api.editor.clearSelection()
    api.refresh()
    const oldTarget = api.editor.entities[0].id
    const beforeOldDelete = api.editor.entities.length
    api.editor.select(oldTarget)
    api.runCommand('cmd:delete')
    assert.equal(api.editor.entities.length, beforeOldDelete - 1)
  } finally {
    dispose()
  }
})

test('视口 M3：dimLinear 空回车点选线段（空点/非线段留在选择模式），落成线性标注', async () => {
  const { api, dispose } = await mountViewport()
  try {
    api.fit()
    const before = api.editor.entities.length

    assert.equal(api.runCommandLine('dimLinear').ok, true)
    assert.match(api.commandPrompt().text, /指定第一条尺寸界线原点/)
    assert.equal(api.commandPrompt().step, 0)

    // 初始提示的空回车走「点选线段」而不是"重复上一命令"。
    assert.equal(api.runCommandLine('').ok, true)
    assert.equal(api.commandPrompt().step, 'segment')
    assert.match(api.commandPrompt().text, /点击一条线段/)
    assert.equal(api.editor.entities.length, before, '切换模式不落图元')

    // 点空处：留在选择模式并提示。
    clickAt(api, api.worldToScreen(5, 80))
    assert.equal(api.commandPrompt().step, 'segment')
    assert.ok(
      stateEvents.some(
        (event) =>
          event.type === 'bio:draft-command-message' &&
          event.detail.kind === 'hint' &&
          /未点中线段/.test(event.detail.text),
      ),
    )

    // 点到圆（非线段）：同样留在选择模式并提示。
    clickAt(api, api.worldToScreen(60, 50))
    assert.equal(api.commandPrompt().step, 'segment')
    assert.ok(
      stateEvents.some(
        (event) =>
          event.type === 'bio:draft-command-message' &&
          event.detail.kind === 'hint' &&
          /只能选择直线段/.test(event.detail.text),
      ),
    )

    // 点中底部线段：两个端点直接成为尺寸界线原点，下一步是尺寸线位置。
    clickAt(api, api.worldToScreen(50, 0))
    assert.equal(api.commandPrompt().step, 2)
    assert.match(api.commandPrompt().text, /指定尺寸线位置/)

    // 尺寸线位置用命令栏坐标输入。
    assert.equal(api.runCommandLine('50,40').ok, true)
    assert.equal(api.editor.entities.length, before + 1)
    const dimension = api.editor.entities.at(-1)
    assert.equal(dimension.kind, 'dimension')
    assert.equal(dimension.dimType, 'linear')
    assert.equal(dimension.measurement, 100)
    assert.deepEqual(dimension.points3d, [0, 0, 0, 100, 0, 0, 50, 40, 0])
  } finally {
    dispose()
  }
})

test('视口 M3：dimAligned 画布 Enter 点选线段、按 Enter 退回手动三点、Esc 取消', async () => {
  const { api, dispose } = await mountViewport()
  try {
    api.fit()
    const before = api.editor.entities.length

    assert.equal(api.runCommandLine('dimAligned').ok, true)
    globalThis.__dispatchWindowKey('Enter')
    assert.equal(api.commandPrompt().step, 'segment', '画布 Enter 也要进入线段点选模式')
    assert.match(api.commandPrompt().text, /点击一条线段/)

    // 点中竖直线段 [100,0]-[100,100]，再点尺寸线位置。
    clickAt(api, api.worldToScreen(100, 50))
    assert.equal(api.commandPrompt().step, 2)
    clickAt(api, api.worldToScreen(80, 50))
    assert.equal(api.editor.entities.length, before + 1)
    const aligned = api.editor.entities.at(-1)
    assert.equal(aligned.kind, 'dimension')
    assert.equal(aligned.dimType, 'aligned')
    assert.equal(aligned.measurement, 100)
    assert.deepEqual(aligned.points3d, [100, 0, 0, 100, 100, 0, 80, 50, 0])

    // 再按一次 Enter：退回手动指定两点（原有三点流程仍可用）。
    assert.equal(api.runCommandLine('dimLinear').ok, true)
    api.runCommandLine('')
    assert.equal(api.commandPrompt().step, 'segment')
    api.runCommandLine('')
    assert.equal(api.commandPrompt().step, 0)
    assert.match(api.commandPrompt().text, /指定第一条尺寸界线原点/)
    api.runCommandLine('0,0')
    api.runCommandLine('100,0')
    api.runCommandLine('50,80')
    assert.equal(api.editor.entities.length, before + 2)
    assert.equal(api.editor.entities.at(-1).dimType, 'linear')

    // 线段点选模式下 Esc 取消命令，不落图元。
    api.runCommandLine('dimLinear')
    api.runCommandLine('')
    assert.equal(api.commandPrompt().step, 'segment')
    globalThis.__dispatchWindowKey('Escape')
    assert.equal(api.commandPrompt().active, false)
    assert.equal(api.state().tool, 'select')
    assert.equal(api.editor.entities.length, before + 2)
  } finally {
    dispose()
  }
})

test('视口 M3：线段点选也支持多段线的单击段', async () => {
  const { api, dispose } = await mountViewport()
  try {
    api.fit()
    const before = api.editor.entities.length
    api.runCommandLine('dimAligned')
    api.runCommandLine('')
    assert.equal(api.commandPrompt().step, 'segment')

    // 多段线 [0,10]-[30,10]-[30,40] 的第一段中点。
    clickAt(api, api.worldToScreen(15, 10))
    assert.equal(api.commandPrompt().step, 2)
    api.runCommandLine('15,30')
    assert.equal(api.editor.entities.length, before + 1)
    const dimension = api.editor.entities.at(-1)
    assert.equal(dimension.kind, 'dimension')
    assert.equal(dimension.dimType, 'aligned')
    assert.equal(dimension.measurement, 30)
    assert.deepEqual(dimension.points3d, [0, 10, 0, 30, 10, 0, 15, 30, 0])
  } finally {
    dispose()
  }
})

test('视口 M3：文字高度/角度逐步确认——默认值、非法输入、内容边界与只作用本次图元', async () => {
  const { api, dispose } = await mountViewport()
  try {
    api.fit()
    const textCount = () => api.editor.entities.filter((entity) => entity.kind === 'text').length
    const styleHeightBefore = api.currentStyles().textHeight
    const countBefore = textCount()

    // 命令栏启动 + 画布点插入点。
    assert.equal(api.runCommandLine('text').ok, true)
    clickAt(api, api.worldToScreen(20, 20))
    let prompt = api.commandPrompt()
    assert.equal(prompt.step, 'height')
    assert.match(prompt.text, /文字高度/)
    assert.match(prompt.text, /Enter 使用默认/)
    assert.equal(prompt.acceptsNumber, true)
    assert.equal(prompt.awaitingText, false)
    assert.ok(prompt.chips.some((chip) => chip.action === 'cancel'))
    assert.equal(textCount(), countBefore, '确认高度/角度前不落文字图元')

    // 非法高度（0 / 负数 / 非数字）留在高度步骤并提示。
    for (const invalid of ['0', '-12', 'abc']) {
      assert.equal(api.runCommandLine(invalid).ok, false)
      assert.equal(api.commandPrompt().step, 'height', `非法高度 ${invalid} 不应前进`)
      assert.equal(textCount(), countBefore)
    }

    // 输入正高度 → 角度步骤。
    assert.equal(api.runCommandLine('120').ok, true)
    prompt = api.commandPrompt()
    assert.equal(prompt.step, 'angle')
    assert.match(prompt.text, /旋转角度/)
    assert.match(prompt.text, /Enter 使用 0/)
    assert.equal(prompt.acceptsNumber, true)
    assert.equal(prompt.awaitingText, false)

    // 非法角度留在角度步骤。
    assert.equal(api.runCommandLine('xyz').ok, false)
    assert.equal(api.commandPrompt().step, 'angle')

    // 画布 Enter 接受角度默认 0 → 进入文字内容步骤。
    globalThis.__dispatchWindowKey('Enter')
    prompt = api.commandPrompt()
    assert.equal(prompt.step, 'text')
    assert.match(prompt.text, /输入文字内容/)
    assert.equal(prompt.awaitingText, true)
    assert.equal(prompt.acceptsNumber, false)

    // 空内容（含纯空格）拒绝并留在内容步骤。
    assert.equal(api.runCommandLine('   ').ok, false)
    assert.equal(api.commandPrompt().step, 'text')
    assert.equal(textCount(), countBefore)

    // 内容整行作为文字（保留内部空格），落成图元。
    assert.equal(api.runCommandLine('  标高 3.000  ').ok, true)
    assert.equal(textCount(), countBefore + 1)
    const styled = api.editor.entities.at(-1)
    assert.equal(styled.kind, 'text')
    assert.equal(styled.text, '标高 3.000')
    assert.equal(styled.textHeight, 120, '本次输入的高度只落在这个图元')
    assert.equal(styled.rotation, undefined, '默认角度 0 不写 rotation 字段')
    assert.equal(api.currentStyles().textHeight, styleHeightBefore, '不改全局文字样式字高')

    // 空回车取当前文字样式默认字高；角度输入为度数，落图为弧度。
    assert.equal(api.runCommandLine('text').ok, true)
    clickAt(api, api.worldToScreen(30, 30))
    assert.equal(api.commandPrompt().step, 'height')
    assert.equal(api.runCommandLine('').ok, true)
    assert.equal(api.commandPrompt().step, 'angle')
    assert.equal(api.runCommandLine('45').ok, true)
    assert.equal(api.commandPrompt().step, 'text')
    assert.equal(api.runCommandLine('斜向文字').ok, true)
    const slanted = api.editor.entities.at(-1)
    assert.equal(slanted.kind, 'text')
    assert.equal(slanted.text, '斜向文字')
    assert.equal(slanted.textHeight, styleHeightBefore, 'Enter 取当前文字样式字高')
    assert.ok(Math.abs(slanted.rotation - Math.PI / 4) < 1e-12, '45° → π/4 弧度')
    assert.equal(api.currentStyles().textHeight, styleHeightBefore)
  } finally {
    dispose()
  }
})

test('视口 M3：文字/引线高度、角度、内容任一阶段 Esc 都可取消且不落图元', async () => {
  const { api, dispose } = await mountViewport()
  try {
    api.fit()
    const countAll = () => api.editor.entities.length
    const before = countAll()

    // 高度阶段 Esc。
    api.runCommandLine('text')
    clickAt(api, api.worldToScreen(20, 20))
    assert.equal(api.commandPrompt().step, 'height')
    globalThis.__dispatchWindowKey('Escape')
    assert.equal(api.commandPrompt().active, false)
    assert.equal(api.state().tool, 'select')
    assert.equal(countAll(), before)

    // 角度阶段 Esc。
    api.runCommandLine('text')
    clickAt(api, api.worldToScreen(20, 20))
    api.runCommandLine('')
    assert.equal(api.commandPrompt().step, 'angle')
    globalThis.__dispatchWindowKey('Escape')
    assert.equal(api.commandPrompt().active, false)
    assert.equal(countAll(), before)

    // 文字内容阶段 Esc。
    api.runCommandLine('text')
    clickAt(api, api.worldToScreen(20, 20))
    api.runCommandLine('')
    api.runCommandLine('')
    assert.equal(api.commandPrompt().step, 'text')
    globalThis.__dispatchWindowKey('Escape')
    assert.equal(api.commandPrompt().active, false)
    assert.equal(countAll(), before)

    // 取消后可以重新启动并正常完成（没有残留 pending 状态）。
    api.runCommandLine('text')
    clickAt(api, api.worldToScreen(20, 20))
    api.runCommandLine('')
    api.runCommandLine('')
    assert.equal(api.runCommandLine('恢复正常').ok, true)
    assert.equal(countAll(), before + 1)
  } finally {
    dispose()
  }
})

test('视口 M3：leader 三步定位后确认高度/角度，文字部分带字高与 rotation', async () => {
  const { api, dispose } = await mountViewport()
  try {
    api.fit()
    const before = api.editor.entities.length
    api.runCommandLine('leader')
    api.runCommandLine('0,0')
    api.runCommandLine('20,20')
    api.runCommandLine('60,20')
    assert.equal(api.commandPrompt().step, 'height')

    // 画布 Enter 取默认高度 → 角度阶段；输入 45° → 内容阶段。
    globalThis.__dispatchWindowKey('Enter')
    assert.equal(api.commandPrompt().step, 'angle')
    assert.equal(api.runCommandLine('45').ok, true)
    assert.equal(api.commandPrompt().step, 'text')
    assert.equal(api.runCommandLine('详见结施-01').ok, true)

    const created = api.editor.entities.slice(before)
    const label = created.find((entity) => entity.kind === 'text')
    assert.ok(label, '引线应落文字图元')
    assert.equal(label.text, '详见结施-01')
    assert.equal(label.textHeight, api.currentStyles().textHeight)
    assert.ok(Math.abs(label.rotation - Math.PI / 4) < 1e-12)

    // 引线几何不变：折线仍是三个定位点。
    const leaderLine = created.find((entity) => entity.kind === 'polyline')
    assert.ok(leaderLine, '引线折线仍应存在')
    assert.deepEqual(leaderLine.points, [0, 0, 20, 20, 60, 20])

    // 与不带高度/角度时的引线几何逐项一致（文字位置也不变）。
    const baseline = api.annotate.buildLeader({
      points: [[0, 0], [20, 20], [60, 20]],
      label: '详见结施-01',
    })
    assert.deepEqual(
      created.filter((entity) => entity.kind !== 'text').map((entity) => entity.points),
      baseline.filter((entity) => entity.kind !== 'text').map((entity) => entity.points),
    )
  } finally {
    dispose()
  }
})

test('视口 M3：动态输入 HUD 显示长度/角度与输入回显，关闭后隐藏，提交/Esc/离开清理', async () => {
  const { api, dispose } = await mountViewport()
  try {
    const bubble = api.dynamicInputElement()
    assert.equal(bubble.dataset.role, 'cad-dynamic-input')
    assert.match(bubble.style.cssText, /pointer-events:none/u, '气泡不能拦截点击')
    assert.equal(bubble.style.display, 'none', '空闲/未进入画布时隐藏')
    assert.equal(api.commandState().dynamicInputEnabled, true)
    assert.equal(api.state().dynamicInputEnabled, true)

    api.fit()
    const at = api.worldToScreen(75, 75)
    // 空闲时指针在画布内也不显示。
    pointer(api, 'pointermove', at)
    assert.equal(bubble.style.display, 'none')

    // polyline 会话（点不完，方便验证提交后仍显示）：参考点是会话上一点 (0,0)，
    // 光标 (75,75) → 长 106.1 · 角 45.0°。
    assert.equal(api.runCommandLine('polyline').ok, true)
    assert.equal(api.runCommandLine('0,0').ok, true)
    pointer(api, 'pointermove', at)
    assert.equal(bubble.style.display, 'block')
    assert.match(bubble.textContent, /长 106\.1 · 角 45\.0°/u)
    const left = Number.parseFloat(bubble.style.left)
    const top = Number.parseFloat(bubble.style.top)
    assert.ok(left > 0 && left < 800, `气泡 left 应夹在画布内：${bubble.style.left}`)
    assert.ok(top > 0 && top < 600, `气泡 top 应夹在画布内：${bubble.style.top}`)

    // 命令坞（provider）输入变化 → 气泡回显当前输入。
    globalThis.__dispatchWindowEvent('bio:draft-command-input', {
      providerId: 'bio-plugin-cad',
      text: '5000',
    })
    assert.match(bubble.textContent, /输入 5000/u)

    // 提交：回显立即清掉，但会话未结束，长度/角度继续显示。
    assert.equal(api.runCommandLine('5000').ok, true)
    assert.doesNotMatch(bubble.textContent, /输入/u)
    assert.match(bubble.textContent, /长 /u)

    // 关闭开关：气泡隐藏，但命令输入不受影响。
    assert.equal(api.setDynamicInput(false).ok, true)
    assert.equal(api.commandState().dynamicInputEnabled, false)
    assert.equal(api.state().dynamicInputEnabled, false)
    assert.equal(bubble.style.display, 'none')
    globalThis.__dispatchWindowEvent('bio:draft-command-input', {
      providerId: 'bio-plugin-cad',
      text: '6000',
    })
    pointer(api, 'pointermove', api.worldToScreen(60, 60))
    assert.equal(bubble.style.display, 'none', '关闭后即使有输入也不显示气泡')
    assert.equal(api.runCommandLine('6000').ok, true, '关闭 HUD 不影响命令输入')
    assert.equal(bubble.style.display, 'none')

    // 重新打开：当前会话立即恢复气泡。
    assert.equal(api.setDynamicInput(true).ok, true)
    assert.equal(api.commandState().dynamicInputEnabled, true)
    assert.equal(bubble.style.display, 'block')
    assert.match(bubble.textContent, /长 /u)

    // Esc 取消：气泡隐藏，旧回显不残留到下一轮命令。
    globalThis.__dispatchWindowEvent('bio:draft-command-input', {
      providerId: 'bio-plugin-cad',
      text: 'oops',
    })
    assert.match(bubble.textContent, /输入 oops/u)
    globalThis.__dispatchWindowKey('Escape')
    assert.equal(bubble.style.display, 'none')
    assert.equal(bubble.textContent, '')
    assert.equal(api.runCommandLine('line').ok, true)
    assert.equal(api.runCommandLine('0,0').ok, true)
    pointer(api, 'pointermove', at)
    assert.match(bubble.textContent, /长 /u)
    assert.doesNotMatch(bubble.textContent, /输入/u)

    // 指针离开画布：隐藏；空闲/无活动提示：保持隐藏。
    pointer(api, 'pointerleave', at)
    assert.equal(bubble.style.display, 'none')
    api.cancelCommand()
    assert.equal(api.commandPrompt().active, false)
    pointer(api, 'pointermove', at)
    assert.equal(bubble.style.display, 'none')
  } finally {
    dispose()
  }
})

test('视口 M3：动态输入 HUD 在文字步骤复用待确认定位点，并回显数值/文本', async () => {
  const { api, dispose } = await mountViewport()
  try {
    api.fit()
    api.setTool('text')
    api.clickWorld([[10, 10]])
    assert.equal(api.commandPrompt().step, 'height')

    const bubble = api.dynamicInputElement()
    const at = api.worldToScreen(10, 30)
    // 参考点是待确认文字的定位点 (10,10)，而不是任何已落的图元。
    pointer(api, 'pointermove', at)
    assert.equal(bubble.style.display, 'block')
    assert.match(bubble.textContent, /长 20\.0 · 角 90\.0°/u)

    globalThis.__dispatchWindowEvent('bio:draft-command-input', {
      providerId: 'bio-plugin-cad',
      text: '300',
    })
    assert.match(bubble.textContent, /输入 300/u)
    assert.equal(api.runCommandLine('300').ok, true)
    assert.equal(api.commandPrompt().step, 'angle')
    assert.doesNotMatch(bubble.textContent, /输入/u, '提交后回显清空，提示仍在')

    assert.equal(api.runCommandLine('0').ok, true)
    assert.equal(api.commandPrompt().step, 'text')
    globalThis.__dispatchWindowEvent('bio:draft-command-input', {
      providerId: 'bio-plugin-cad',
      text: '屋面 层',
    })
    assert.match(bubble.textContent, /输入 屋面 层/u)

    const before = api.editor.entities.length
    assert.equal(api.runCommandLine('屋面 层').ok, true)
    assert.ok(api.editor.entities.length > before, '文字输入仍正常落图元')
    assert.equal(bubble.style.display, 'none', '内容提交后命令结束，气泡隐藏')
    assert.equal(bubble.textContent, '')
  } finally {
    dispose()
  }
})
