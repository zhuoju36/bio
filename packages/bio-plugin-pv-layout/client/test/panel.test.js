import assert from 'node:assert/strict'
import { test } from 'node:test'

import { createDefaultPvProject } from '@building-in-one/bio-pv-core'

import { getLocale, setLocale } from '../i18n.js'
import { createPvLayoutPanel } from '../panel.js'

function createFakeDom() {
  const doc = {
    createElement(tag) {
      const listeners = new Map()
      const classes = new Set()
      const node = {
        tagName: tag.toUpperCase(),
        className: '',
        dataset: {},
        type: '',
        min: '',
        step: '',
        value: '',
        disabled: false,
        hidden: false,
        textContent: '',
        children: [],
        ownerDocument: null,
        classList: {
          toggle(name, force) {
            if (force === undefined) {
              if (classes.has(name)) classes.delete(name)
              else classes.add(name)
            } else if (force) {
              classes.add(name)
            } else {
              classes.delete(name)
            }
          },
          contains(name) {
            return classes.has(name)
          },
        },
        append(...items) {
          for (const item of items) this.children.push(item)
        },
        replaceChildren(...items) {
          this.children = [...items]
        },
        addEventListener(event, handler) {
          const list = listeners.get(event) ?? []
          list.push(handler)
          listeners.set(event, list)
        },
        dispatch(event) {
          for (const handler of listeners.get(event) ?? []) handler({ target: this })
        },
      }
      node.ownerDocument = doc
      return node
    },
  }
  const container = doc.createElement('div')
  return { doc, container }
}

function findOne(root, predicate) {
  if (predicate(root)) return root
  for (const child of root.children ?? []) {
    const found = findOne(child, predicate)
    if (found !== null) return found
  }
  return null
}

function createMockSession(initialState) {
  let state = initialState
  const listeners = new Set()
  const calls = []
  return {
    calls,
    getState: () => state,
    subscribe(listener) {
      listeners.add(listener)
      return () => listeners.delete(listener)
    },
    setState(next) {
      state = next
      for (const listener of listeners) listener(state)
    },
    async setRoofSizeMm(widthMm, heightMm) {
      calls.push(['setRoofSizeMm', widthMm, heightMm])
      return { ok: true }
    },
    async setArrayBlock(patch) {
      calls.push(['setArrayBlock', patch])
      return { ok: true }
    },
  }
}

test('B3-M23：空数值输入传出 NaN 而非 0', () => {
  const project = createDefaultPvProject()
  const session = createMockSession({
    busy: false,
    project,
    derived: null,
    issues: [],
    error: null,
  })
  const { container } = createFakeDom()
  const panel = createPvLayoutPanel({
    session,
    onNew: () => {},
    onOpen: () => {},
    onSave: () => {},
  })
  const unmount = panel.mount(container)

  const roofWidth = findOne(container, (n) => n.dataset?.field === 'roof-width-m')
  const columnGap = findOne(container, (n) => n.dataset?.field === 'array-column-gap')

  roofWidth.value = '   '
  roofWidth.dispatch('change')
  assert.equal(session.calls[0][0], 'setRoofSizeMm')
  assert.equal(Number.isNaN(session.calls[0][1]), true)

  columnGap.value = ''
  columnGap.dispatch('change')
  assert.equal(session.calls[1][0], 'setArrayBlock')
  assert.equal(Number.isNaN(session.calls[1][1].columnGapMm), true)

  unmount()
})

test('B3-M23 & B3-H14：非原点矩形或含孔洞屋面禁用宽高输入并显示提示，超大顶点轮廓不栈溢出', () => {
  const plain = createDefaultPvProject()
  const session = createMockSession({
    busy: false,
    project: plain,
    derived: null,
    issues: [],
    error: null,
  })
  const { container } = createFakeDom()
  const panel = createPvLayoutPanel({
    session,
    onNew: () => {},
    onOpen: () => {},
    onSave: () => {},
  })
  const unmount = panel.mount(container)

  const roofWidth = findOne(container, (n) => n.dataset?.field === 'roof-width-m')
  const roofHeight = findOne(container, (n) => n.dataset?.field === 'roof-height-m')
  const roofHint = findOne(container, (n) => n.dataset?.role === 'pv-roof-hint')

  assert.equal(roofWidth.disabled, false)
  assert.equal(roofHeight.disabled, false)
  assert.equal(roofHint.hidden, true)

  // 含孔洞的矩形屋面应禁用宽高输入并显示提示。
  const withHole = structuredClone(plain)
  withHole.roofs[0].surfaces[0].holes = [
    [
      [1000, 1000],
      [2000, 1000],
      [2000, 2000],
      [1000, 2000],
    ],
  ]
  session.setState({ busy: false, project: withHole, derived: null, issues: [], error: null })
  assert.equal(roofWidth.disabled, true)
  assert.equal(roofHeight.disabled, true)
  assert.equal(roofHint.hidden, false)
  assert.notEqual(roofHint.textContent.trim(), '')

  // 超大顶点数量多边形不应触发 Math.max(...xs) 栈溢出，同时保持禁用。
  const manyVertices = structuredClone(plain)
  manyVertices.roofs[0].surfaces[0].outline = Array.from({ length: 200000 }, (_, i) => [
    i === 0 ? 0 : 12000,
    i === 0 ? 0 : 8000,
  ])
  assert.doesNotThrow(() => {
    session.setState({ busy: false, project: manyVertices, derived: null, issues: [], error: null })
  })
  assert.equal(roofWidth.value, '12')
  assert.equal(roofHeight.value, '8')
  assert.equal(roofWidth.disabled, true)
  assert.equal(roofHeight.disabled, true)

  // 切回普通原点矩形后恢复可编辑并隐藏提示。
  session.setState({ busy: false, project: plain, derived: null, issues: [], error: null })
  assert.equal(roofWidth.disabled, false)
  assert.equal(roofHeight.disabled, false)
  assert.equal(roofHint.hidden, true)

  unmount()
})

test('B3-L9：切换语言实时更新光伏布置面板文案，卸载后取消订阅', () => {
  const previous = getLocale()
  const session = createMockSession({
    busy: false,
    project: null,
    derived: null,
    issues: [],
    error: null,
  })
  const { container } = createFakeDom()
  const panel = createPvLayoutPanel({
    session,
    onNew: () => {},
    onOpen: () => {},
    onSave: () => {},
  })
  try {
    setLocale('zh-CN')
    const unmount = panel.mount(container)
    const headline = findOne(container, (n) => n.className === 'bio-pv-headline')
    const buttonNew = findOne(container, (n) => n.dataset?.action === 'new')
    const meta = findOne(container, (n) => n.dataset?.role === 'pv-project-meta')
    const orientation = findOne(container, (n) => n.dataset?.field === 'array-orientation')

    assert.equal(panel.title, '光伏项目')
    assert.equal(headline.textContent, '屋顶分布式光伏')
    assert.equal(buttonNew.textContent, '新建')
    assert.equal(meta.textContent, '尚未载入有效光伏项目。')
    assert.equal(orientation.children[0].textContent, '纵向')

    setLocale('en-US')
    assert.equal(panel.title, 'PV project')
    assert.equal(headline.textContent, 'Rooftop distributed PV')
    assert.equal(buttonNew.textContent, 'New')
    assert.equal(meta.textContent, 'No valid PV project is loaded yet.')
    assert.equal(orientation.children[0].textContent, 'Portrait')

    unmount()
    setLocale('zh-CN')
    assert.equal(headline.textContent, 'Rooftop distributed PV', '卸载后不应再响应语言变更')
  } finally {
    setLocale(previous)
  }
})
