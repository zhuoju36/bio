/**
 * 左栏项目浏览器 DOM 层测试（P5：图层树虚拟化 / 布局读取优化）。
 *
 * 钉住的验收点：
 *  1. **311 层只渲染视口 + overscan 行**（远小于 311），首屏行数可复算；
 *  2. **滚动后窗口平移**：rAF 合并滚动事件、行数不随滚动增长；
 *  3. **小列表走原路径**（<50 行整段渲染，没有虚拟列表）；
 *  4. **图层行交互**：选择 / 可见性 / 设为当前层 仍回写会话；
 *  5. **模型树展开折叠 + 对象行选择/可见性**：扁平化后交互不变；
 *  6. **选中态按需行读取**：滚动进窗口的新行不会错误地全部高亮（旧实现
 *     把 visibleIds 当选中集合）；
 *  7. **卸载**：解绑滚动监听、DOM 清空。
 *
 * 只用手写 DOM 替身（`geo-browser-dom-stub.js`），不依赖浏览器；真机验收
 * 由 P5 的 Playwright 脚本另行覆盖。
 */

import assert from 'node:assert/strict'
import { afterEach, beforeEach, test } from 'node:test'

import { createGeoBrowserPanel } from '../geo-browser.js'
import { computeVirtualWindow } from '../geo-browser-model.js'
import { click, createStubDocument, findByClass } from './geo-browser-dom-stub.js'

const VIEWPORT_HEIGHT = 653
const ROW_HEIGHT = 26
const ROW_PITCH = 27 // 图层列表：26px 行高 + 1px 间距

/* ─────────────────────── 环境替身 ─────────────────────── */

let rafQueue = []
let rafSeq = 0

function installAnimationFrame() {
  rafQueue = []
  rafSeq = 0
  globalThis.requestAnimationFrame = (callback) => {
    rafSeq += 1
    rafQueue.push({ id: rafSeq, callback })
    return rafSeq
  }
  globalThis.cancelAnimationFrame = (id) => {
    rafQueue = rafQueue.filter((entry) => entry.id !== id)
  }
}

function flushFrames() {
  const queue = rafQueue
  rafQueue = []
  for (const entry of queue) entry.callback(0)
}

beforeEach(() => {
  installAnimationFrame()
})

afterEach(() => {
  delete globalThis.requestAnimationFrame
  delete globalThis.cancelAnimationFrame
  delete globalThis.ResizeObserver
})

/* ─────────────────────── 文档 / 会话替身 ─────────────────────── */

/** 图层：前 311 层里有嵌套（parentId 指向上一层），覆盖「含嵌套子图层」。 */
function makeLayer(index) {
  const id = `ly-${index}`
  const layer = {
    id,
    name: `图层 ${index}`,
    visible: true,
    locked: false,
    order: index - 1,
    color: '#336699',
  }
  if (index > 1 && index % 7 === 0) layer.parentId = `ly-${index - 1}`
  return layer
}

function makeDocument({ layers = 10, objectsPerLayer = 1 } = {}) {
  const layerList = Array.from({ length: layers }, (_, index) => makeLayer(index + 1))
  const objects = []
  for (let layerIndex = 1; layerIndex <= layers; layerIndex += 1) {
    for (let offset = 0; offset < objectsPerLayer; offset += 1) {
      objects.push({
        kind: 'point',
        id: `pt-${layerIndex}-${offset}`,
        layerId: `ly-${layerIndex}`,
        point: [layerIndex, offset, 0],
      })
    }
  }
  return {
    format: 'bio-arch',
    version: 5,
    units: 'm',
    tolerance: 1e-6,
    layers: layerList,
    currentLayerId: 'ly-1',
    counters: { point: objects.length, layer: layerList.length },
    objects,
  }
}

function createSession(document) {
  const calls = {
    select: [],
    selectMany: [],
    selectLayer: [],
    update: [],
    updateLayer: [],
    setCurrentLayer: [],
  }
  const state = {
    loaded: true,
    document,
    selectedIds: [],
    selectedId: null,
    selectedLayerId: null,
    history: { depth: 0, canUndo: false, canRedo: false, undoLabel: '' },
  }
  return {
    calls,
    state,
    getState: () => state,
    subscribe: () => () => {},
    select(id) {
      calls.select.push(id)
      state.selectedId = id
      state.selectedIds = id === null ? [] : [id]
    },
    selectMany(ids) {
      calls.selectMany.push([...ids])
      state.selectedIds = [...ids]
      state.selectedId = ids.length > 0 ? ids[0] : null
    },
    selectLayer(id) {
      calls.selectLayer.push(id)
      state.selectedLayerId = id
    },
    async update(id, patch) {
      calls.update.push({ id, patch })
      return { ok: true }
    },
    async updateLayer(id, patch) {
      calls.updateLayer.push({ id, patch })
      return { ok: true }
    },
    async updateBatch() {
      return { ok: true }
    },
    async setCurrentLayer(id) {
      calls.setCurrentLayer.push(id)
      return { ok: true }
    },
  }
}

function mountPanel(session, panelOptions = {}) {
  const doc = createStubDocument({ clientHeight: VIEWPORT_HEIGHT })
  const container = doc.createElement('div')
  const unmount = createGeoBrowserPanel(session, panelOptions).mount(container, {})
  const body = findByClass(container, 'bio-browser-body')[0]
  assert.ok(body, '面板必须挂载出滚动容器 .bio-browser-body')
  return { container, body, unmount }
}

function layerIdsInDom(body) {
  return body.querySelectorAll('[data-geo-layer-id]').map((row) => row.getAttribute('data-geo-layer-id'))
}

function virtualRowCount(body) {
  return body.querySelectorAll('[data-virtual-row]').length
}

function expectedWindow({ count, scrollTop = 0, offsetTop = 0, pitch = ROW_PITCH }) {
  return computeVirtualWindow({
    count,
    scrollTop,
    offsetTop,
    viewportHeight: VIEWPORT_HEIGHT,
    rowPitch: pitch,
    overscan: 10,
  })
}

function selectModelTab(container) {
  const tab = container.querySelector('[data-browser-tab="model"]')
  assert.ok(tab, '必须有「模型」页签')
  click(tab)
}

async function flushMicrotasks() {
  await new Promise((resolve) => setTimeout(resolve, 0))
}

/* ─────────────────────── 图层页签 ─────────────────────── */

test('311 层：首屏只渲染视口 + overscan 行（DOM 行数远小于 311）', () => {
  const document = makeDocument({ layers: 311, objectsPerLayer: 0 })
  const session = createSession(document)
  const { body } = mountPanel(session)

  const window = expectedWindow({ count: 311 })
  const rows = body.querySelectorAll('[data-geo-layer][data-geo-layer-id]')
  const viewportRows = Math.ceil(VIEWPORT_HEIGHT / ROW_PITCH)

  assert.equal(rows.length, window.end - window.start)
  assert.equal(rows.length, 35, '653px 高、27px 行距：25 个视口行 + 10 行 overscan')
  assert.ok(rows.length < 311)
  assert.ok(
    rows.length <= viewportRows + 20,
    `DOM 行数 ${rows.length} 应 ≤ 视口行数 + 20（${viewportRows + 20}）`,
  )
  assert.equal(virtualRowCount(body), rows.length)
  assert.equal(rows[0].getAttribute('data-geo-layer-id'), 'ly-1')
  assert.equal(rows.at(-1).getAttribute('data-geo-layer-id'), 'ly-35')

  const list = body.querySelector('[data-role="browser-virtual-list"]')
  assert.ok(list, '大列表必须走虚拟列表')
  assert.equal(
    list.style['--bio-virtual-height'],
    `${311 * ROW_PITCH}px`,
    '占位高度 = 行数 × 行距（走 CSS 变量，不写内联属性）',
  )
})

test('滚动 1000px：rAF 合并、窗口平移、DOM 行数不增长', () => {
  const document = makeDocument({ layers: 311, objectsPerLayer: 0 })
  const session = createSession(document)
  const { body } = mountPanel(session)
  assert.equal(layerIdsInDom(body).length, 35)

  body.scrollTop = 1000
  // 一帧内连发三次 scroll：只应排队一次窗口重算。
  body.dispatch('scroll')
  body.dispatch('scroll')
  body.dispatch('scroll')
  assert.equal(rafQueue.length, 1, '滚动事件必须用 rAF 合并')
  flushFrames()

  const window = expectedWindow({ count: 311, scrollTop: 1000 })
  const ids = layerIdsInDom(body)
  assert.equal(ids.length, window.end - window.start)
  assert.equal(ids[0], 'ly-28', '窗口起点 = 第 37 行可见 − 10 行 overscan')
  assert.equal(ids.at(-1), 'ly-72')
  assert.ok(ids.length <= Math.ceil(VIEWPORT_HEIGHT / ROW_PITCH) + 20)

  // 再滚到另一个位置：行数保持同一上限（离开窗口的节点被回收）。
  body.scrollTop = 1600
  body.dispatch('scroll')
  flushFrames()
  const scrolled = layerIdsInDom(body)
  assert.equal(scrolled.length, 45)
  assert.equal(scrolled[0], 'ly-50')
  assert.equal(virtualRowCount(body), scrolled.length)

  // 向上滚（rotateUp 路径）：窗口回移，行按 index 升序、不能越界取行。
  body.scrollTop = 200
  body.dispatch('scroll')
  flushFrames()
  const back = layerIdsInDom(body)
  const backWindow = expectedWindow({ count: 311, scrollTop: 200 })
  assert.equal(back.length, backWindow.end - backWindow.start)
  assert.equal(back[0], 'ly-1')
  assert.equal(back.at(-1), `ly-${backWindow.end}`)

  // 直接滚回顶部：跨度超过窗口长度时走整窗重建，同样不能抛异常。
  body.scrollTop = 0
  body.dispatch('scroll')
  flushFrames()
  assert.equal(layerIdsInDom(body).length, 35)
})

test('小列表（<50 行）走原路径：整段渲染、没有虚拟列表', () => {
  const document = makeDocument({ layers: 10, objectsPerLayer: 0 })
  const session = createSession(document)
  const { body } = mountPanel(session)

  const ids = layerIdsInDom(body)
  assert.deepEqual(ids, Array.from({ length: 10 }, (_, index) => `ly-${index + 1}`))
  assert.equal(virtualRowCount(body), 0)
  assert.equal(body.querySelector('[data-role="browser-virtual-list"]'), null)
})

test('图层行交互：整层选择 / 可见性 / 设为当前层', async () => {
  const document = makeDocument({ layers: 311, objectsPerLayer: 1 })
  const session = createSession(document)
  const { body } = mountPanel(session)

  const row = body.querySelector('[data-geo-layer-id="ly-2"]')
  assert.ok(row, 'ly-2 必须在首屏窗口里')
  click(row)
  assert.deepEqual(session.calls.selectLayer, ['ly-2'])
  assert.deepEqual(session.calls.selectMany, [['pt-2-0']])

  const eye = row.querySelector('[data-layer-toggle="visible"]')
  assert.ok(eye)
  click(eye, { target: eye })
  await flushMicrotasks()
  assert.deepEqual(session.calls.updateLayer, [{ id: 'ly-2', patch: { visible: false } }])

  const current = row.querySelector('[data-layer-action="current"]')
  assert.ok(current)
  click(current, { target: current })
  await flushMicrotasks()
  assert.deepEqual(session.calls.setCurrentLayer, ['ly-2'])

  const lock = row.querySelector('[data-layer-toggle="lock"]')
  assert.ok(lock)
  click(lock, { target: lock })
  await flushMicrotasks()
  assert.deepEqual(session.calls.updateLayer.at(-1), { id: 'ly-2', patch: { locked: true } })
})

test('行内重命名：编辑态退回整段渲染（输入框/错误行依赖真实行），结束再虚拟化', () => {
  const document = makeDocument({ layers: 311, objectsPerLayer: 0 })
  const session = createSession(document)
  const { body } = mountPanel(session)
  assert.equal(virtualRowCount(body), 35)

  // 双击行内改名：编辑期间关闭虚拟化，311 行全在 DOM 里，输入框在行内。
  const row = body.querySelector('[data-geo-layer-id="ly-2"]')
  row.dispatch('dblclick', { target: row })
  const input = body.querySelector('.bio-geo-layer-name-input')
  assert.ok(input, '行内编辑框必须挂在真实图层行里')
  assert.equal(input.value, '图层 2')
  assert.equal(layerIdsInDom(body).length, 311)
  assert.equal(virtualRowCount(body), 0)

  // Esc 取消编辑：回到虚拟列表（首屏窗口 35 行）。
  input.dispatch('keydown', { key: 'Escape' })
  assert.equal(body.querySelector('.bio-geo-layer-name-input'), null)
  assert.equal(virtualRowCount(body), 35)
})

test('组页签：R6 文档组 + 旧编组分段展示，点击整组选择', async () => {
  const document = makeDocument({ layers: 1, objectsPerLayer: 0 })
  const objects = []
  for (let group = 1; group <= 3; group += 1) {
    for (let member = 0; member < 2; member += 1) {
      objects.push({
        kind: 'point',
        id: `pt-g${group}-${member}`,
        layerId: 'ly-1',
        point: [group, member, 0],
        ...(group === 3 ? { style: { group: '旧组' } } : {}),
      })
    }
  }
  document.objects = objects
  document.counters = { point: objects.length, layer: 1 }
  document.groups = [
    { id: 'grp-1', name: '结构组', objectIds: ['pt-g1-0', 'pt-g1-1'] },
    { id: 'grp-2', name: '设备组', objectIds: ['pt-g2-0', 'pt-g2-1'] },
  ]
  const session = createSession(document)
  const { container, body } = mountPanel(session)

  click(container.querySelector('[data-browser-tab="groups"]'))
  const rows = body.querySelectorAll('[data-browser-group]')
  assert.equal(rows.length, 3)
  const documentRows = body.querySelectorAll('[data-browser-group][data-group-source="document"]')
  const legacyRows = body.querySelectorAll('[data-browser-group][data-group-source="legacy"]')
  assert.equal(documentRows.length, 2)
  assert.equal(legacyRows.length, 1)
  assert.equal(documentRows[0].getAttribute('data-group-name'), '结构组')
  assert.equal(documentRows[0].getAttribute('data-group-id'), 'grp-1')

  click(documentRows[0])
  assert.deepEqual(session.calls.selectMany, [['pt-g1-0', 'pt-g1-1']])

  click(legacyRows[0])
  assert.deepEqual(session.calls.selectMany.at(-1), ['pt-g3-0', 'pt-g3-1'])
  // 组管理器提供成员查看/改名/删除按钮（具体对话框由 index 注入，不在本测覆盖）。
  assert.ok(documentRows[0].querySelector('[data-group-action="members"]'))
  assert.ok(documentRows[0].querySelector('[data-group-action="rename"]'))
  assert.ok(documentRows[0].querySelector('[data-group-action="delete"]'))
})
test('模型树：扁平行虚拟化 + 展开折叠 + 对象行选择/可见性', async () => {
  const document = makeDocument({ layers: 60, objectsPerLayer: 2 })
  const session = createSession(document)
  const { container, body } = mountPanel(session)

  selectModelTab(container)
  assert.equal(body.querySelectorAll('[data-role="browser-virtual-list"]').length, 1)

  const window = expectedWindow({ count: 180, pitch: ROW_HEIGHT }) // 60 头 + 120 对象
  assert.equal(virtualRowCount(body), window.end - window.start)

  const firstHead = body.querySelector('[data-browser-layer-group="ly-1"]')
  assert.ok(firstHead, '首个图层头必须渲染')
  const firstObject = body.querySelector('[data-geo-object][data-geo-id="pt-1-0"]')
  assert.ok(firstObject, '图层头后面紧跟对象行')

  // 折叠：对象行消失（只留头），展开恢复。
  const arrowOf = (head) => head.querySelector('.bio-browser-layer-count').textContent
  assert.equal(arrowOf(firstHead), '▾')
  click(firstHead)
  const collapsedHead = body.querySelector('[data-browser-layer-group="ly-1"]')
  assert.equal(arrowOf(collapsedHead), '▸')
  assert.equal(body.querySelector('[data-geo-id="pt-1-0"]'), null)
  click(collapsedHead)
  const expandedHead = body.querySelector('[data-browser-layer-group="ly-1"]')
  assert.equal(arrowOf(expandedHead), '▾')
  assert.ok(body.querySelector('[data-geo-id="pt-1-0"]'))

  // 对象行：点选 → 会话选中；眼睛 → ByObject 可见性。
  const objectRow = body.querySelector('[data-geo-object][data-geo-id="pt-1-0"]')
  click(objectRow)
  assert.deepEqual(session.calls.select, ['pt-1-0'])

  const eye = objectRow.querySelector('[data-object-toggle="visible"]')
  click(eye, { target: eye })
  await flushMicrotasks()
  assert.deepEqual(session.calls.update, [
    { id: 'pt-1-0', patch: { style: { visible: false } } },
  ])
})

test('311 层模型树：DOM 行数有上限，只有选中的对象行高亮', () => {
  const document = makeDocument({ layers: 311, objectsPerLayer: 1 })
  const session = createSession(document)
  session.state.selectedIds = ['pt-1-0']
  session.state.selectedId = 'pt-1-0'
  const { container, body } = mountPanel(session)

  selectModelTab(container)
  const window = expectedWindow({ count: 400, pitch: ROW_HEIGHT }) // 200 头 + 200 对象
  const count = virtualRowCount(body)
  assert.equal(count, window.end - window.start)
  assert.ok(count < 311, `311 层时 DOM 行数 ${count} 必须远小于层数`)
  assert.ok(count <= Math.ceil(VIEWPORT_HEIGHT / ROW_HEIGHT) + 20)

  const selectedRows = body.querySelectorAll('[data-geo-object].is-selected')
  assert.equal(selectedRows.length, 1, '只有会话选中的对象行高亮')
  assert.equal(selectedRows[0].getAttribute('data-geo-id'), 'pt-1-0')
  assert.ok(body.querySelector('[data-role="browser-more"]'), '还有未显示对象时保留「显示更多」')
})

test('卸载：全部 DOM 清空、滚动事件不再触发窗口计算', () => {
  const document = makeDocument({ layers: 311, objectsPerLayer: 0 })
  const session = createSession(document)
  const { container, body, unmount } = mountPanel(session)
  assert.ok(body.querySelector('[data-role="browser-virtual-list"]'))

  unmount()
  assert.equal(container.childNodes.length, 0)
  rafQueue = []
  body.dispatch('scroll')
  flushFrames()
  assert.equal(rafQueue.length, 0)
})

/* ─────────────────────── 纯计算的边界 ─────────────────────── */

test('虚拟窗口：offsetTop / 越界滚动 / 空列表都不抛异常', () => {
  const base = { count: 311, viewportHeight: VIEWPORT_HEIGHT, rowPitch: ROW_PITCH }
  const withOffset = computeVirtualWindow({ ...base, scrollTop: 1000, offsetTop: 55 })
  assert.equal(withOffset.visibleStart, Math.floor((1000 - 55) / ROW_PITCH))

  const beyond = computeVirtualWindow({ ...base, scrollTop: 999999 })
  assert.ok(beyond.start <= beyond.end)
  assert.equal(beyond.end, 311)

  const empty = computeVirtualWindow({ ...base, count: 0 })
  assert.deepEqual(
    { start: empty.start, end: empty.end, totalHeight: empty.totalHeight },
    { start: 0, end: 0, totalHeight: 0 },
  )

  const malformed = computeVirtualWindow({
    count: Number.NaN,
    viewportHeight: -5,
    rowPitch: Number.NaN,
    scrollTop: Number.NaN,
    offsetTop: Number.NaN,
    overscan: -3,
  })
  assert.deepEqual(
    { start: malformed.start, end: malformed.end },
    { start: 0, end: 0 },
  )
})
