/**
 * 客户端块测试共用的 DOM / 视口夹具。
 *
 * 不是像素测试：只验证视口 API 与文档数据之间的契约（块清单、插入联动、
 * 属性写回、撤销）。DOM 桩与 `test/viewport.smoke.test.js` 同形，避免两套
 * 夹具对"最小 DOM"的口径漂移。
 */

const noop = () => {}

/** 最小 DOM 元素（canvas/面板只需要这些）。 */
export class Element {
  constructor(tag) {
    this.tagName = String(tag).toUpperCase()
    this.style = { cssText: '' }
    this.children = []
    this.dataset = {}
    this.classList = { toggle: noop, add: noop, remove: noop }
    this.id = ''
    this._text = ''
    this._value = ''
    this.type = ''
    this.title = ''
    this.disabled = false
    this.checked = false
    this.hidden = false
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
  get value() { return this._value }
  set value(value) { this._value = value }
  get clientWidth() { return 800 }
  get clientHeight() { return 600 }
  set innerHTML(value) { this._html = value }
  querySelector() { return null }
  querySelectorAll() { return [] }
}

const contextStub = new Proxy(
  {},
  {
    get: (target, key) => {
      if (key in target) return target[key]
      if (key === 'canvas') return null
      return () => {}
    },
    set: (target, key, value) => ((target[key] = value), true),
  },
)

/**
 * 测试图纸：2 个普通块 + 1 个匿名块 + 1 个未引用普通块，
 * COLUMN 有 3 个插入（含属性），BEAM 定义里嵌套引用 COLUMN。
 */
export const DRAWING = {
  name: 'blocks',
  title: '块测试',
  backend: 'stub',
  version: '1',
  format: 'dxf',
  layers: ['0', '梁', '标注'],
  layerColors: [],
  bbox: { minX: -100, minY: -300, maxX: 500, maxY: 100 },
  skipped: 0,
  // 样式表：一个自定义标注样式 + 一个自定义文字样式，当前标注样式是自定义的。
  dimStyles: [
    {
      name: 'Standard',
      textHeight: 2.5,
      arrowSize: 2.5,
      extensionOffset: 0.625,
      extensionExtend: 1.25,
      dimLineGap: 0.625,
      precision: 2,
      scale: 1,
      textStyle: 'Standard',
    },
    {
      name: '出图',
      textHeight: 300,
      arrowSize: 200,
      extensionOffset: 100,
      extensionExtend: 200,
      dimLineGap: 80,
      precision: 3,
      scale: 1,
      textStyle: '宋体',
      color: '#ff0000',
    },
  ],
  textStyles: [
    { name: 'Standard', fontFamily: 'txt', height: 0, widthFactor: 1, oblique: 0 },
    {
      name: '宋体',
      fontFamily: 'simsun.ttf',
      bigFont: 'bigfont.shx',
      height: 0,
      widthFactor: 0.8,
      oblique: 0.17453292519943295,
    },
  ],
  dimStyleCurrent: '出图',
  textStyleCurrent: 'Standard',
  blocks: [
    {
      name: 'COLUMN',
      basePoint: [0, 0, 0],
      entities: [
        { kind: 'line', layer: '梁', points: [0, 0, 100, 0] },
        { kind: 'line', layer: '梁', points: [100, 0, 100, 100] },
        { kind: 'line', layer: '梁', points: [100, 100, 0, 100] },
        { kind: 'line', layer: '梁', points: [0, 100, 0, 0] },
      ],
    },
    {
      name: 'BEAM',
      basePoint: [0, 0, 0],
      entities: [
        { kind: 'line', layer: '梁', points: [-200, 0, 200, 0] },
        { kind: 'insert', layer: '0', blockName: 'COLUMN', points: [200, 0] },
      ],
    },
    {
      name: 'UNUSED',
      basePoint: [0, 0, 0],
      entities: [{ kind: 'circle', layer: '0', points: [0, 0, 10] }],
    },
    {
      name: '*U1',
      anonymous: true,
      basePoint: [0, 0, 0],
      entities: [{ kind: 'circle', layer: '0', points: [0, 0, 5] }],
    },
  ],
  entities: [
    {
      kind: 'insert',
      layer: '0',
      blockName: 'COLUMN',
      points: [0, 0],
      attributes: [{ tag: 'NO', value: 'C1' }],
    },
    {
      kind: 'insert',
      layer: '0',
      blockName: 'COLUMN',
      points: [200, 0],
      attributes: [
        { tag: 'NO', value: 'C2' },
        { tag: 'GRADE', value: 'C40' },
      ],
    },
    { kind: 'insert', layer: '0', blockName: 'COLUMN', points: [400, 0] },
    { kind: 'insert', layer: '0', blockName: 'BEAM', points: [100, -150] },
    { kind: 'line', layer: '梁', points: [-100, -300, 500, -300] },
  ],
}

/** 安装最小 DOM + fetch；返回写盘请求体与状态事件数组。 */
export function installDom() {
  const savedBodies = []
  const stateEvents = []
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
  globalThis.CustomEvent = class {
    constructor(type, options) { this.type = type; this.detail = options?.detail }
  }
  globalThis.fetch = async (path, options = {}) => {
    const url = String(path)
    const body = typeof options.body === 'string' ? JSON.parse(options.body) : {}
    if (url.startsWith('/api/profile')) {
      return { ok: true, json: async () => ({ capabilities: { struct: false } }) }
    }
    if (url.startsWith('/api/settings')) {
      return { ok: true, json: async () => ({ entries: [] }) }
    }
    if (url.startsWith('/api/draft?name=')) {
      return { ok: true, json: async () => DRAWING }
    }
    if (url.startsWith('/api/draft/save-as') || url.startsWith('/api/draft/save-to')) {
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
  return { savedBodies, stateEvents }
}

/** 挂载视口并等待首屏图纸装载完成。 */
export async function mountViewport() {
  const { draftViewportPanel } = await import('../viewport.js')
  const container = new Element('div')
  const dispose = draftViewportPanel.mount(container)
  for (let attempt = 0; attempt < 100; attempt += 1) {
    const api = globalThis.window.__draftViewportApi
    if (api?.commandState?.().drawingLoaded === true) return { api, dispose }
    await new Promise((resolve) => setTimeout(resolve, 10))
  }
  throw new Error('视口首屏图纸在 1 秒内没有装载完成')
}

/** 用块名找插入实体（顶层）。 */
export function insertsOf(api, name) {
  return api.editor.entities.filter(
    (entity) => entity.kind === 'insert' && entity.blockName === name,
  )
}

/** 从插入的显示缓存里取属性文本（`TAG=VALUE`）。 */
export function attributeTexts(insert) {
  return (insert.preview ?? [])
    .filter((piece) => piece.kind === 'text' && piece.attribute === true)
    .map((piece) => piece.text)
}

/** 递归查找 DOM 桩里带 data-role 的元素。 */
export function findByRole(root, role) {
  if (root === null || root === undefined) return null
  if (root.dataset?.role === role) return root
  for (const child of root.children ?? []) {
    const found = findByRole(child, role)
    if (found !== null) return found
  }
  return null
}

export function findAllByRole(root, role, out = []) {
  if (root === null || root === undefined) return out
  if (root.dataset?.role === role) out.push(root)
  for (const child of root.children ?? []) findAllByRole(child, role, out)
  return out
}
