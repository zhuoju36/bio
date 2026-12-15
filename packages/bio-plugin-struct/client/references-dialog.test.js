/**
 * 参照导入 / 管理对话框测试（node --test；最小 DOM stub + 注入 fetch）。
 *
 * 覆盖纯函数（选项构造 / 度→弧度 / 原点解析 / 告警摘要）与 DOM 交互：
 *  - 绑定模式上传 → 请求体是 `{source:{kind:'upload'}, mode:'bind', options}`；
 *  - 链接模式只接受 path 来源，上传来源被明确拒绝；
 *  - 参照管理：勾选显隐发 PATCH，确认后删除发 DELETE，列表随服务端刷新。
 */
import assert from 'node:assert/strict'
import test from 'node:test'

import {
  REFERENCE_IMPORT_DIALOG_ID,
  REFERENCE_MANAGE_DIALOG_ID,
  buildReferenceImportOptions,
  openReferenceImportDialog,
  openReferenceManagerDialog,
  parseReferenceNumberInput,
  parseReferenceOriginInput,
  summarizeReferenceWarnings,
} from './references-dialog.js'

/* ─────────────────────────── DOM stub ─────────────────────────── */

class FakeElement {
  constructor(tagName, ownerDocument) {
    this.tagName = String(tagName).toUpperCase()
    this.ownerDocument = ownerDocument
    this.children = []
    this.dataset = {}
    this.attributes = {}
    this.listeners = new Map()
    this.parentNode = null
    this.className = ''
    this.hidden = false
    this.disabled = false
    this.value = ''
    this.checked = false
    this.type = ''
    this._text = ''
  }

  get textContent() {
    return this._text + this.children.map((child) => child.textContent).join('')
  }

  set textContent(value) {
    this._text = String(value ?? '')
    this.children = []
  }

  append(...nodes) {
    for (const node of nodes) {
      if (node === null || node === undefined) continue
      node.parentNode = this
      this.children.push(node)
    }
  }

  replaceChildren(...nodes) {
    this.children = []
    this._text = ''
    this.append(...nodes)
  }

  addEventListener(type, listener) {
    const list = this.listeners.get(type) ?? []
    list.push(listener)
    this.listeners.set(type, list)
  }

  dispatch(type) {
    for (const listener of [...(this.listeners.get(type) ?? [])]) {
      listener({ type, target: this, preventDefault() {}, stopPropagation() {} })
    }
  }

  setAttribute(name, value) {
    this.attributes[name] = String(value)
  }

  getAttribute(name) {
    return this.attributes[name] ?? null
  }

  remove() {
    if (this.parentNode === null) return
    const index = this.parentNode.children.indexOf(this)
    if (index >= 0) this.parentNode.children.splice(index, 1)
    this.parentNode = null
  }
}

class FakeDocument {
  createElement(tagName) {
    return new FakeElement(tagName, this)
  }
}

function findAll(root, predicate, output = []) {
  if (predicate(root)) output.push(root)
  for (const child of root.children) findAll(child, predicate, output)
  return output
}

const byRole = (root, role) =>
  findAll(root, (node) => node.dataset !== undefined && node.dataset.role === role)
const oneByRole = (root, role) => byRole(root, role)[0]
const oneByAction = (root, action) =>
  findAll(root, (node) => node.dataset !== undefined && node.dataset.action === action)[0]

const flush = () => new Promise((resolve) => setImmediate(resolve))
async function settle(rounds = 10) {
  for (let index = 0; index < rounds; index += 1) await flush()
}

function createHandle() {
  const doc = new FakeDocument()
  const body = new FakeElement('div', doc)
  const footer = new FakeElement('div', doc)
  const handle = {
    doc,
    body,
    footer,
    closed: false,
    errors: [],
    busy: [],
    shell: null,
    close() {
      this.closed = true
    },
    setError(message) {
      this.errors.push(message)
    },
    setBusy(value, label) {
      this.busy.push({ value, label })
    },
    focusInitial() {},
    setOnSubmit(fn) {
      this.onSubmit = fn
    },
  }
  return handle
}

function createApi(handle, picked) {
  const api = {
    openDialogShell(settings) {
      handle.shell = settings
      return handle
    },
    fileIO: {
      async pick() {
        return typeof picked === 'function' ? picked() : picked
      },
    },
  }
  return api
}

function mockResponse(status, body) {
  return {
    ok: status >= 200 && status < 300,
    status,
    async text() {
      return JSON.stringify(body)
    },
  }
}

/* ─────────────────────────── 纯函数 ─────────────────────────── */

test('parseReferenceNumberInput / parseReferenceOriginInput：空串与非数不伪造', () => {
  assert.equal(parseReferenceNumberInput(''), null)
  assert.equal(parseReferenceNumberInput('  '), null)
  assert.equal(parseReferenceNumberInput('abc'), null)
  assert.equal(parseReferenceNumberInput(' 0.001 '), 0.001)
  assert.deepEqual(parseReferenceOriginInput(''), { ok: true, value: null })
  assert.deepEqual(parseReferenceOriginInput('1,2,3'), { ok: true, value: [1, 2, 3] })
  assert.deepEqual(parseReferenceOriginInput('1 2 -3'), { ok: true, value: [1, 2, -3] })
  assert.deepEqual(parseReferenceOriginInput('1,2'), { ok: false })
  assert.deepEqual(parseReferenceOriginInput('a,b,c'), { ok: false })
})

test('buildReferenceImportOptions：只发填写字段，旋转度→弧度，非法输入就地报错', () => {
  const filled = buildReferenceImportOptions({
    name: ' 平面 ',
    unitScaleText: '0.001',
    originText: '1,2,3',
    rotationText: '90',
    color: '#FF8800',
    visible: false,
  })
  assert.equal(filled.ok, true)
  assert.deepEqual(filled.options, {
    name: '平面',
    visible: false,
    unitScale: 0.001,
    origin: [1, 2, 3],
    rotation: Math.PI / 2,
    color: '#FF8800',
  })
  assert.deepEqual(buildReferenceImportOptions({}), { ok: true, options: {} })
  assert.equal(buildReferenceImportOptions({ unitScaleText: '0' }).ok, false)
  assert.match(buildReferenceImportOptions({ unitScaleText: '0' }).message, /单位比例/u)
  assert.equal(buildReferenceImportOptions({ originText: '1,2' }).ok, false)
  assert.match(buildReferenceImportOptions({ originText: '1,2' }).message, /原点/u)
  assert.equal(buildReferenceImportOptions({ rotationText: 'abc' }).ok, false)
  assert.match(buildReferenceImportOptions({ rotationText: 'abc' }).message, /旋转/u)
  assert.equal(buildReferenceImportOptions({ color: 'red' }).ok, false)
  assert.match(buildReferenceImportOptions({ color: 'red' }).message, /颜色/u)
})

test('summarizeReferenceWarnings：最多列 3 条，其余给数量', () => {
  assert.equal(summarizeReferenceWarnings([]), '')
  assert.equal(summarizeReferenceWarnings(null), '')
  assert.equal(summarizeReferenceWarnings(['a', 'b']), 'a；b')
  assert.equal(summarizeReferenceWarnings(['a', 'b', 'c', 'd']), 'a；b；c；… 等 4 条')
  assert.equal(summarizeReferenceWarnings(['a', 'b', 'c', 'd'], 2), 'a；b；… 等 4 条')
})

/* ─────────────────────────── 导入对话框 ─────────────────────────── */

test('导入参照（绑定 + 上传）：请求体带 source/mode/options，成功后刷新并通知', async () => {
  const handle = createHandle()
  const api = createApi(handle, {
    kind: 'upload',
    name: 'plan.dxf',
    bytes: new Uint8Array([1, 2, 3]),
  })
  const calls = []
  const notifications = []
  let refreshCalls = 0
  const fetchImpl = async (url, init = {}) => {
    calls.push({
      url,
      method: init.method,
      body: typeof init.body === 'string' ? JSON.parse(init.body) : undefined,
    })
    return mockResponse(200, {
      ok: true,
      reference: { id: 'ref-1', name: '平面参照' },
      segmentCount: 2,
      warnings: ['跳过 1 个文字图元'],
    })
  }
  const store = {
    workspaceId: 'test:proj',
    refreshReferences: async () => {
      refreshCalls += 1
    },
  }
  openReferenceImportDialog(api, {
    store,
    fetchImpl,
    notify: (message, tone) => notifications.push({ message, tone }),
    refresh: () => store.refreshReferences(),
  })
  assert.equal(handle.shell.id, REFERENCE_IMPORT_DIALOG_ID)
  const root = handle.body.children[0]
  assert.ok(root !== undefined)

  // 切到绑定模式。
  const bindMode = oneByRole(root, 'mode-bind')
  bindMode.checked = true
  bindMode.dispatch('change')

  // 选择文件。
  const pickButton = oneByRole(root, 'pick')
  pickButton.dispatch('click')
  await settle()
  const fileInfo = oneByRole(root, 'file-info')
  assert.equal(fileInfo.textContent, 'plan.dxf')
  assert.equal(pickButton.disabled, false)

  // 填选项。
  oneByRole(root, 'name').value = '平面参照'
  oneByRole(root, 'unit-scale').value = '0.001'
  oneByRole(root, 'origin').value = '1,2,3'
  oneByRole(root, 'rotation').value = '90'
  oneByRole(root, 'color').value = '#ff8800'
  oneByRole(root, 'visible').checked = true

  const importButton = oneByAction(handle.footer, 'import')
  assert.equal(importButton.disabled, false)
  importButton.dispatch('click')
  await settle()

  assert.equal(calls.length, 1)
  assert.equal(calls[0].url, '/api/struct/references/import?workspace=test%3Aproj')
  assert.equal(calls[0].method, 'POST')
  assert.deepEqual(calls[0].body, {
    source: { kind: 'upload', name: 'plan.dxf', bytesBase64: 'AQID' },
    mode: 'bind',
    options: {
      name: '平面参照',
      unitScale: 0.001,
      origin: [1, 2, 3],
      rotation: Math.PI / 2,
      color: '#ff8800',
    },
  })
  assert.equal(refreshCalls, 1)
  assert.equal(handle.closed, true)
  assert.ok(notifications.some((item) => /已导入参照/u.test(item.message)))
  assert.ok(notifications.some((item) => item.tone === 'warn' && /告警/u.test(item.message)))
})

test('导入参照（链接 + 路径）：接受 path 来源，请求体 mode=link', async () => {
  const handle = createHandle()
  const api = createApi(handle, { kind: 'path', path: '/allowed/plan.dxf' })
  const calls = []
  const fetchImpl = async (url, init = {}) => {
    calls.push({ url, body: typeof init.body === 'string' ? JSON.parse(init.body) : undefined })
    return mockResponse(200, {
      ok: true,
      reference: { id: 'ref-1', name: 'plan.dxf' },
      segmentCount: 1,
      warnings: [],
    })
  }
  openReferenceImportDialog(api, {
    store: { workspaceId: 'test:proj' },
    fetchImpl,
    notify: () => {},
    refresh: async () => {},
  })
  const root = handle.body.children[0]
  oneByRole(root, 'pick').dispatch('click')
  await settle()
  assert.equal(oneByRole(root, 'file-info').textContent, 'plan.dxf')
  const importButton = oneByAction(handle.footer, 'import')
  assert.equal(importButton.disabled, false)
  importButton.dispatch('click')
  await settle()
  assert.equal(calls[0].body.mode, 'link')
  assert.deepEqual(calls[0].body.source, { kind: 'path', path: '/allowed/plan.dxf' })
  assert.equal(handle.closed, true)
})

test('导入参照（链接 + 上传）：明确拒绝而不是偷偷当链接导入', async () => {
  const handle = createHandle()
  const api = createApi(handle, {
    kind: 'upload',
    name: 'plan.dxf',
    bytesBase64: 'AQID',
  })
  let fetchCalls = 0
  openReferenceImportDialog(api, {
    store: { workspaceId: 'test:proj' },
    fetchImpl: async () => {
      fetchCalls += 1
      return mockResponse(500, { ok: false })
    },
    notify: () => {},
  })
  const root = handle.body.children[0]
  oneByRole(root, 'pick').dispatch('click')
  await settle()
  const status = oneByRole(root, 'status')
  assert.match(status.textContent, /链接模式需要本机路径/u)
  assert.equal(oneByRole(root, 'file-info').textContent, '')
  assert.equal(oneByAction(handle.footer, 'import').disabled, true)
  assert.equal(fetchCalls, 0)
})

test('导入失败不关窗：服务端原文显示在状态 / setError', async () => {
  const handle = createHandle()
  const api = createApi(handle, {
    kind: 'upload',
    name: 'plan.dxf',
    bytes: new Uint8Array([1]),
  })
  openReferenceImportDialog(api, {
    store: { workspaceId: 'test:proj' },
    fetchImpl: async () =>
      mockResponse(422, {
        ok: false,
        error: { code: 'reference-empty-geometry', message: '没有可显示的线框几何' },
      }),
    notify: () => {},
  })
  const root = handle.body.children[0]
  const bindMode = oneByRole(root, 'mode-bind')
  bindMode.checked = true
  bindMode.dispatch('change')
  oneByRole(root, 'pick').dispatch('click')
  await settle()
  oneByAction(handle.footer, 'import').dispatch('click')
  await settle()
  assert.equal(handle.closed, false)
  const status = oneByRole(root, 'status')
  assert.match(status.textContent, /没有可显示的线框几何/u)
  assert.ok(handle.errors.some((message) => /没有可显示的线框几何/u.test(String(message))))
})

/* ─────────────────────────── 参照管理 ─────────────────────────── */

test('参照管理：列表、勾选显隐发 PATCH、确认后删除发 DELETE，并刷新 store', async () => {
  const handle = createHandle()
  const api = createApi(handle, null)
  const calls = []
  const notifications = []
  let refreshCalls = 0
  let references = [
    {
      id: 'ref-1',
      name: '平面参照',
      format: 'dxf',
      source: { mode: 'bind', path: 'references-files/ref-1-plan.dxf' },
      visible: true,
      color: '#8fb8d8',
      transform: { unitScale: 1, origin: [0, 0, 0], rotation: 0 },
      createdAt: '2026-01-01T00:00:00.000Z',
      persisted: true,
      exists: true,
    },
  ]
  const fetchImpl = async (url, init = {}) => {
    const method = init.method ?? 'GET'
    const body = typeof init.body === 'string' ? JSON.parse(init.body) : undefined
    calls.push({ url, method, body })
    if (url.startsWith('/api/struct/references/geometry')) {
      return mockResponse(200, { ok: true, persistent: true, references: [] })
    }
    if (method === 'PATCH') {
      const patch = body ?? {}
      references = references.map((item) =>
        item.id === 'ref-1' ? { ...item, ...patch } : item,
      )
      return mockResponse(200, { ok: true, reference: references[0] })
    }
    if (method === 'DELETE') {
      references = []
      return mockResponse(200, { ok: true, removed: true })
    }
    return mockResponse(200, { ok: true, persistent: true, references })
  }
  const confirmCalls = []
  const store = {
    workspaceId: 'test:proj',
    referencesGeometry: [
      { id: 'ref-1', status: 'ok', warnings: ['跳过 1 个文字图元'] },
    ],
    refreshReferences: async () => {
      refreshCalls += 1
    },
  }
  openReferenceManagerDialog(api, {
    store,
    fetchImpl,
    notify: (message, tone) => notifications.push({ message, tone }),
    refresh: () => store.refreshReferences(),
    confirm: async (options) => {
      confirmCalls.push(options)
      return true
    },
  })
  assert.equal(handle.shell.id, REFERENCE_MANAGE_DIALOG_ID)
  await settle()
  const root = handle.body.children[0]
  const rows = () =>
    findAll(
      root,
      (node) => node.dataset !== undefined && node.dataset.referenceId === 'ref-1',
    )
  assert.equal(rows().length, 1)
  const firstRow = rows()[0]
  // 几何 warnings 来自 store.referencesGeometry。
  assert.ok(
    findAll(firstRow, (node) => node.dataset.role === 'geometry-warnings').length === 1,
  )

  // 取消勾选 → PATCH {visible:false}。
  const visibleCheckbox = oneByRole(firstRow, 'visible')
  visibleCheckbox.checked = false
  visibleCheckbox.dispatch('change')
  await settle()
  const patchCall = calls.find((call) => call.method === 'PATCH')
  assert.ok(patchCall !== undefined)
  assert.equal(patchCall.url, '/api/struct/references/ref-1?workspace=test%3Aproj')
  assert.deepEqual(patchCall.body, { visible: false })
  assert.equal(refreshCalls, 1)

  // 删除 → 确认 → DELETE → 列表清空。
  const rowAfterPatch = rows()[0]
  const deleteButton = oneByAction(rowAfterPatch, 'delete')
  deleteButton.dispatch('click')
  await settle()
  assert.equal(confirmCalls.length, 1)
  assert.match(confirmCalls[0].message, /平面参照/u)
  const deleteCall = calls.find((call) => call.method === 'DELETE')
  assert.ok(deleteCall !== undefined)
  assert.equal(deleteCall.url, '/api/struct/references/ref-1?workspace=test%3Aproj')
  assert.equal(refreshCalls, 2)
  assert.equal(rows().length, 0)
  assert.ok(notifications.some((item) => /已删除参照/u.test(item.message)))
})

test('参照管理：缺失文件 / 会话级不持久化都有可见标注', async () => {
  const handle = createHandle()
  const api = createApi(handle, null)
  const fetchImpl = async () =>
    mockResponse(200, {
      ok: true,
      persistent: false,
      references: [
        {
          id: 'ref-missing',
          name: '丢失的参照',
          format: 'dwg',
          source: { mode: 'link', path: '/gone/plan.dwg' },
          visible: true,
          color: '#8fb8d8',
          transform: { unitScale: 1, origin: [0, 0, 0], rotation: 0 },
          createdAt: '2026-01-01T00:00:00.000Z',
          persisted: false,
          exists: false,
          missingReason: 'file-not-found: 文件不存在',
        },
      ],
    })
  openReferenceManagerDialog(api, {
    store: { workspaceId: 'portal-frame' },
    fetchImpl,
    notify: () => {},
    refresh: async () => {},
  })
  await settle()
  const root = handle.body.children[0]
  const banner = oneByRole(root, 'persistent')
  assert.equal(banner.hidden, false)
  assert.match(banner.textContent, /内存工作台/u)
  const missing = byRole(root, 'missing')
  assert.equal(missing.length, 1)
  assert.match(missing[0].textContent, /文件缺失/u)
  assert.match(root.textContent, /仅本会话/u)
})
