/**
 * 「编辑轴网」对话框测试（node --test；DOM 用最小 stub，fetch 注入，无网络）。
 *
 * 覆盖两层：
 *  - **纯函数**：曲线 ↔ 表单回填、度/弧度换算、字段 diff（只发改动字段）、
 *    本地校验（非法输入不发请求）；
 *  - **DOM 交互**：用 stub document 打开对话框，切列表项 → 改输入 → 保存 /
 *    删除，断言真正发出去的 PATCH / DELETE 请求体。
 *
 * 真机路径（真实 Chromium + 服务端 + `store.refreshDocument`）由
 * `docs/ui-mockups/real/axes-ribbon-acceptance.mjs` 覆盖。
 */
import assert from 'node:assert/strict'
import test from 'node:test'

import {
  AXES_EDIT_DIALOG_ID,
  curveToForm,
  degToRad,
  ellipseRotationRadians,
  formToPatch,
  isReadonlyKind,
  openAxesEditDialog,
  parseVec3Text,
  radToDeg,
  rotationXAxis,
} from './axes-edit-dialog.js'
import { t } from './i18n.js'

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
    this.rows = 0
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
const byAction = (root, action) =>
  findAll(root, (node) => node.dataset !== undefined && node.dataset.action === action)
const oneByAction = (root, action) => byAction(root, action)[0]
const itemOf = (list, id) =>
  list.children.find((node) => node.dataset !== undefined && node.dataset.axisId === String(id))

const flush = () => new Promise((resolve) => setImmediate(resolve))
async function settle(rounds = 8) {
  for (let index = 0; index < rounds; index += 1) await flush()
}

/* ─────────────────────────── 夹具 ─────────────────────────── */

const AXES = [
  {
    id: 1,
    name: 'A1',
    visible: true,
    curve: {
      kind: 'line',
      start: [0, 0, 3.5],
      end: [6, 0, 3.5],
      parameterization: { domain: [0, 1] },
    },
  },
  {
    id: 2,
    name: 'A2',
    visible: true,
    curve: {
      kind: 'arc',
      center: [3, 0, 1.5],
      normal: [0, 0, 1],
      radius: 1.5,
      startAngle: 0,
      endAngle: Math.PI,
    },
  },
  {
    id: 3,
    name: 'A3',
    visible: false,
    curve: {
      kind: 'polyline',
      vertices: [
        [0, 0, 0],
        [1, 0, 0],
        [1, 1, 0],
      ],
      closed: true,
    },
  },
  {
    id: 4,
    name: 'A4',
    visible: true,
    curve: {
      kind: 'ellipse',
      center: [0, 0, 0],
      normal: [0, 0, 1],
      xAxis: [0, 1, 0],
      majorRadius: 2,
      minorRadius: 1,
      startAngle: 0,
      endAngle: Math.PI * 2,
    },
  },
  {
    id: 5,
    name: 'A5',
    visible: true,
    curve: {
      kind: 'nurbs-curve',
      degree: 2,
      controlPoints: [
        [0, 0, 1],
        [3, 0, 4],
        [6, 0, 1],
      ],
      knots: [0, 1],
      multiplicities: [3, 3],
      periodic: false,
    },
  },
]

const AXIS_BY_ID = Object.fromEntries(AXES.map((axis) => [axis.id, axis]))

/**
 * 打开对话框。
 *
 * @param {{
 *   axes?: object[],
 *   confirmResult?: boolean,
 *   getFailure?: object | null,
 *   onPatch?: (id:number, patch:object) => void,
 *   onDelete?: (id:number) => void,
 *   refreshError?: string | null,
 * }} [options]
 */
async function openDialog(options = {}) {
  const doc = new FakeDocument()
  const body = new FakeElement('div', doc)
  body.ownerDocument = doc
  const footer = new FakeElement('div', doc)
  const shellOptions = []
  const notifications = []
  const confirmCalls = []
  const events = { shellOptions, notifications, confirmCalls }
  const handle = {
    body,
    footer,
    errors: [],
    busyCalls: [],
    closed: false,
    close() {
      this.closed = true
    },
    setError(message) {
      this.errors.push(message)
    },
    setBusy(value, label) {
      this.busyCalls.push({ value, label })
    },
    focusInitial() {
      this.focused = true
    },
    setOnSubmit(listener) {
      this.onSubmit = listener
    },
  }
  const axes = (options.axes ?? AXES).map((axis) => structuredClone(axis))
  const calls = []
  const fetchImpl = async (url, init = {}) => {
    const method = init.method ?? 'GET'
    calls.push({ url, method, body: init.body })
    if (method === 'GET' && url === '/api/struct/axes') {
      if (options.getFailure !== undefined && options.getFailure !== null) {
        return {
          ok: false,
          status: 500,
          text: async () => JSON.stringify(options.getFailure),
        }
      }
      return {
        ok: true,
        status: 200,
        text: async () => JSON.stringify({ ok: true, axes, nextAxisId: 9, issues: [] }),
      }
    }
    const patch = /^\/api\/struct\/axes\/(\d+)$/u.exec(url)
    if (method === 'PATCH' && patch !== null) {
      const id = Number(patch[1])
      const parsed = JSON.parse(init.body)
      options.onPatch?.(id, parsed)
      const index = axes.findIndex((axis) => axis.id === id)
      if (index >= 0) {
        const next = structuredClone(axes[index])
        if (parsed.name !== undefined) next.name = parsed.name
        if (parsed.visible !== undefined) next.visible = parsed.visible
        if (parsed.curve !== undefined) next.curve = parsed.curve
        axes[index] = next
        return {
          ok: true,
          status: 200,
          text: async () => JSON.stringify({ ok: true, axis: next, issues: [] }),
        }
      }
      return {
        ok: false,
        status: 404,
        text: async () => JSON.stringify({ ok: false, error: { message: 'axis-not-found' } }),
      }
    }
    if (method === 'DELETE' && patch !== null) {
      const id = Number(patch[1])
      options.onDelete?.(id)
      const index = axes.findIndex((axis) => axis.id === id)
      if (index >= 0) axes.splice(index, 1)
      return {
        ok: true,
        status: 200,
        text: async () => JSON.stringify({ ok: true, removedId: id, axes, nextAxisId: 9 }),
      }
    }
    throw new Error(`未预期的请求：${method} ${url}`)
  }
  const confirmResult = options.confirmResult === true
  const refreshCalls = []
  const api = {
    openDialogShell(settings) {
      shellOptions.push(settings)
      return handle
    },
    notify(message, tone) {
      notifications.push({ message, tone })
    },
    ui: {},
  }
  const dialog = openAxesEditDialog(api, {
    fetchImpl,
    notify: (message, tone) => notifications.push({ message, tone }),
    refresh: async () => {
      refreshCalls.push(true)
      if (typeof options.refreshError === 'string') throw new Error(options.refreshError)
    },
    confirm: async (settings) => {
      confirmCalls.push(settings)
      return confirmResult
    },
  })
  await settle()
  return {
    api,
    handle,
    dialog,
    doc,
    axes,
    calls,
    events,
    refreshCalls,
    notifications,
    confirmCalls,
    root: body,
  }
}

/* ─────────────────────────── 纯函数 ─────────────────────────── */

test('度 / 弧度换算：180° = π，且往返不漂移', () => {
  assert.equal(degToRad(180), Math.PI)
  assert.equal(radToDeg(Math.PI), 180)
  assert.ok(Math.abs(radToDeg(degToRad(-37.5)) + 37.5) < 1e-12)
  assert.equal(Math.round(radToDeg(degToRad(123.456)) * 1e9) / 1e9, 123.456)
})

test('parseVec3Text：接受逗号 / 空格分隔，拒绝缺分量与非有限数', () => {
  assert.deepEqual(parseVec3Text('1, 2, 3'), { ok: true, value: [1, 2, 3] })
  assert.deepEqual(parseVec3Text('1 2 3'), { ok: true, value: [1, 2, 3] })
  assert.equal(parseVec3Text('1, 2').ok, false)
  assert.equal(parseVec3Text('1, 2, abc').ok, false)
  assert.equal(parseVec3Text('').ok, false)
})

test('curveToForm：line / arc / polyline / ellipse 回填为输入框字符串', () => {
  const line = curveToForm(AXIS_BY_ID[1])
  assert.equal(line.kind, 'line')
  assert.equal(line.name, 'A1')
  assert.equal(line.visible, true)
  assert.equal(line.start, '0, 0, 3.5')
  assert.equal(line.end, '6, 0, 3.5')

  const arc = curveToForm(AXIS_BY_ID[2])
  assert.equal(arc.center, '3, 0, 1.5')
  assert.equal(arc.radius, '1.5')
  assert.equal(arc.startAngle, '0', '文档弧度 0 → 界面 0 度')
  assert.equal(arc.endAngle, '180', '文档 π → 界面 180 度')
  assert.deepEqual(arc.normal, [0, 0, 1])

  const polyline = curveToForm(AXIS_BY_ID[3])
  assert.equal(polyline.vertices, '0, 0, 0\n1, 0, 0\n1, 1, 0')
  assert.equal(polyline.closed, true)
  assert.equal(polyline.visible, false)

  const ellipse = curveToForm(AXIS_BY_ID[4])
  assert.equal(ellipse.center, '0, 0, 0')
  assert.equal(ellipse.majorRadius, '2')
  assert.equal(ellipse.minorRadius, '1')
  assert.equal(ellipse.rotation, '90', 'xAxis=[0,1,0] 绕 [0,0,1] 是 90 度')

  const nurbs = curveToForm(AXIS_BY_ID[5])
  assert.equal(nurbs.readonly, true)
  assert.match(nurbs.json, /nurbs-curve/u)
  assert.equal(isReadonlyKind('nurbs-curve'), true)
  assert.equal(isReadonlyKind('polycurve'), true)
  assert.equal(isReadonlyKind('line'), false)
})

test('椭圆旋转：角度 ↔ xAxis 在 [0,0,1] 法向下闭合', () => {
  const curve = { kind: 'ellipse', normal: [0, 0, 1], xAxis: [0, 1, 0] }
  assert.equal(radToDeg(ellipseRotationRadians(curve)), 90)
  const xAxis = rotationXAxis([0, 0, 1], 45)
  assert.ok(Math.abs(xAxis[0] - Math.SQRT1_2) < 1e-12)
  assert.ok(Math.abs(xAxis[1] - Math.SQRT1_2) < 1e-12)
  assert.ok(Math.abs(xAxis[2]) < 1e-12)
})

test('formToPatch：名称 / 可见性改动只发这两个字段，不带 curve', () => {
  const axis = AXIS_BY_ID[1]
  const built = formToPatch(axis, { ...curveToForm(axis), name: 'A1-改', visible: false })
  assert.equal(built.ok, true)
  assert.equal(built.changed, true)
  assert.deepEqual(built.patch, { name: 'A1-改', visible: false })
})

test('formToPatch：line 只改终点时保留起点与 parameterization', () => {
  const axis = AXIS_BY_ID[1]
  const built = formToPatch(axis, { ...curveToForm(axis), end: '7, 0, 4.5' })
  assert.equal(built.ok, true)
  assert.deepEqual(built.patch.curve, {
    kind: 'line',
    start: [0, 0, 3.5],
    end: [7, 0, 4.5],
    parameterization: { domain: [0, 1] },
  })
})

test('formToPatch：arc 角度按度读、按弧度写；法向原样保留', () => {
  const axis = AXIS_BY_ID[2]
  const built = formToPatch(axis, { ...curveToForm(axis), startAngle: '90', endAngle: '270' })
  assert.equal(built.ok, true)
  assert.deepEqual(built.patch.curve, {
    kind: 'arc',
    center: [3, 0, 1.5],
    normal: [0, 0, 1],
    radius: 1.5,
    startAngle: Math.PI / 2,
    endAngle: (3 * Math.PI) / 2,
  })
})

test('formToPatch：polyline 改顶点 / 闭合；ellipse 只在旋转改动时重写 xAxis', () => {
  const polyline = AXIS_BY_ID[3]
  const builtPolyline = formToPatch(polyline, {
    ...curveToForm(polyline),
    vertices: '0, 0, 0\n2, 0, 0',
    closed: false,
  })
  assert.equal(builtPolyline.ok, true)
  assert.deepEqual(builtPolyline.patch.curve, {
    kind: 'polyline',
    vertices: [
      [0, 0, 0],
      [2, 0, 0],
    ],
    closed: false,
  })

  const ellipse = AXIS_BY_ID[4]
  const centerOnly = formToPatch(ellipse, { ...curveToForm(ellipse), center: '1, 0, 0' })
  assert.equal(centerOnly.ok, true)
  assert.deepEqual(centerOnly.patch.curve.center, [1, 0, 0])
  assert.deepEqual(centerOnly.patch.curve.xAxis, [0, 1, 0], '没改旋转就不重算 xAxis')

  const rotated = formToPatch(ellipse, { ...curveToForm(ellipse), rotation: '45' })
  assert.equal(rotated.ok, true)
  const xAxis = rotated.patch.curve.xAxis
  assert.ok(Math.abs(xAxis[0] - Math.SQRT1_2) < 1e-12)
  assert.ok(Math.abs(xAxis[1] - Math.SQRT1_2) < 1e-12)
})

test('formToPatch：没有改动 → changed=false（不发空补丁）', () => {
  for (const axis of AXES) {
    const built = formToPatch(axis, curveToForm(axis))
    assert.equal(built.ok, true)
    assert.equal(built.changed, false, `轴线 #${axis.id} 不应判定为有改动`)
    assert.deepEqual(built.patch, {})
  }
})

test('formToPatch：非法输入就地失败（空值 / 非有限 / 半径 ≤0 / 折线 <2 点）', () => {
  const line = AXIS_BY_ID[1]
  for (const form of [
    { ...curveToForm(line), start: '' },
    { ...curveToForm(line), end: '1, 2' },
    { ...curveToForm(line), end: '1, 2, abc' },
  ]) {
    const built = formToPatch(line, form)
    assert.equal(built.ok, false)
    assert.match(built.message, /有限数字/u)
  }
  const arc = AXIS_BY_ID[2]
  for (const radius of ['0', '-1', '', 'abc']) {
    const built = formToPatch(arc, { ...curveToForm(arc), radius })
    assert.equal(built.ok, false, `radius=${JSON.stringify(radius)} 应被拒绝`)
  }
  assert.match(formToPatch(arc, { ...curveToForm(arc), radius: '0' }).message, /半径/u)

  const polyline = AXIS_BY_ID[3]
  const fewer = formToPatch(polyline, { ...curveToForm(polyline), vertices: '0, 0, 0' })
  assert.equal(fewer.ok, false)
  assert.match(fewer.message, /2 个顶点/u)

  const ellipse = AXIS_BY_ID[4]
  const inverted = formToPatch(ellipse, { ...curveToForm(ellipse), majorRadius: '1', minorRadius: '2' })
  assert.equal(inverted.ok, false)
  assert.match(inverted.message, /长半轴/u)
})

test('formToPatch：NURBS 只允许改名称 / 可见性，不伪造曲线字段', () => {
  const nurbs = AXIS_BY_ID[5]
  const form = { ...curveToForm(nurbs), name: '拱-改', visible: false }
  const built = formToPatch(nurbs, form)
  assert.equal(built.ok, true)
  assert.deepEqual(built.patch, { name: '拱-改', visible: false })
})

/* ─────────────────────────── DOM 交互 ─────────────────────────── */

test('DOM：打开对话框读取列表并回填四种可编辑曲线', async () => {
  const env = await openDialog()
  assert.equal(env.events.shellOptions[0].id, AXES_EDIT_DIALOG_ID)
  assert.equal(env.events.shellOptions[0].title, t('struct.axesEdit.title'))

  const list = oneByRole(env.root, 'axis-list')
  assert.equal(list.children.length, 5, '5 条轴线各一行')
  assert.equal(oneByRole(env.root, 'list-title').textContent, t('struct.axesEdit.listTitle', { count: 5 }))

  // 默认选中第一条（line）。
  const form = oneByRole(env.root, 'form')
  assert.equal(oneByRole(form, 'axis-name').value, 'A1')
  assert.equal(oneByRole(form, 'axis-start').value, '0, 0, 3.5')
  assert.equal(oneByRole(form, 'axis-end').value, '6, 0, 3.5')

  // 切到 arc。
  itemOf(list, 2).dispatch('click')
  assert.equal(oneByRole(form, 'axis-center').value, '3, 0, 1.5')
  assert.equal(oneByRole(form, 'axis-radius').value, '1.5')
  assert.equal(oneByRole(form, 'axis-start-angle').value, '0')
  assert.equal(oneByRole(form, 'axis-end-angle').value, '180')

  // 切到 polyline。
  itemOf(list, 3).dispatch('click')
  assert.equal(oneByRole(form, 'axis-vertices').value, '0, 0, 0\n1, 0, 0\n1, 1, 0')
  assert.equal(oneByRole(form, 'axis-closed').checked, true)

  // 切到 ellipse。
  itemOf(list, 4).dispatch('click')
  assert.equal(oneByRole(form, 'axis-major-radius').value, '2')
  assert.equal(oneByRole(form, 'axis-minor-radius').value, '1')
  assert.equal(oneByRole(form, 'axis-rotation').value, '90')
})

test('DOM：改名称 + 取消可见 → PATCH 只有 name/visible，成功后刷新状态与列表', async () => {
  const env = await openDialog()
  const form = oneByRole(env.root, 'form')
  oneByRole(form, 'axis-name').value = 'A1-改'
  oneByRole(form, 'axis-visible').checked = false
  oneByAction(env.handle.footer, 'save').dispatch('click')
  await settle()

  const patches = env.calls.filter((call) => call.method === 'PATCH')
  assert.equal(patches.length, 1)
  assert.equal(patches[0].url, '/api/struct/axes/1')
  assert.deepEqual(JSON.parse(patches[0].body), { name: 'A1-改', visible: false })
  assert.equal(env.refreshCalls.length, 1, '保存成功后刷新 /api/struct/state')
  assert.equal(env.calls.filter((call) => call.method === 'GET').length, 2, '保存后重读列表')
  assert.equal(env.notifications.at(-1).message, t('struct.axesEdit.saved', { id: 1 }))
})

test('DOM：改 line 终点 → PATCH 只带 curve，起点不动', async () => {
  const env = await openDialog()
  const form = oneByRole(env.root, 'form')
  oneByRole(form, 'axis-end').value = '7, 0, 4.5'
  oneByAction(env.handle.footer, 'save').dispatch('click')
  await settle()

  const patch = JSON.parse(env.calls.find((call) => call.method === 'PATCH').body)
  assert.deepEqual(Object.keys(patch), ['curve'])
  assert.deepEqual(patch.curve.end, [7, 0, 4.5])
  assert.deepEqual(patch.curve.start, [0, 0, 3.5])
  assert.deepEqual(patch.curve.parameterization, { domain: [0, 1] })
})

test('DOM：非法半径阻止提交，显示原因且不发 PATCH', async () => {
  const env = await openDialog()
  const list = oneByRole(env.root, 'axis-list')
  itemOf(list, 2).dispatch('click')
  const form = oneByRole(env.root, 'form')
  oneByRole(form, 'axis-radius').value = '0'
  oneByAction(env.handle.footer, 'save').dispatch('click')
  await settle()

  assert.equal(env.calls.filter((call) => call.method === 'PATCH').length, 0)
  assert.match(oneByRole(env.root, 'status').textContent, /半径/u)
  assert.match(env.handle.errors.at(-1), /半径/u)
})

test('DOM：NURBS 只读（无参数字段、JSON 只读）；保存只发 name', async () => {
  const env = await openDialog()
  const list = oneByRole(env.root, 'axis-list')
  itemOf(list, 5).dispatch('click')
  const form = oneByRole(env.root, 'form')
  assert.equal(oneByRole(form, 'axis-radius'), undefined)
  assert.equal(oneByRole(form, 'axis-start'), undefined)
  const readonly = oneByRole(form, 'axis-readonly-json')
  assert.match(readonly.textContent, /nurbs-curve/u)
  assert.match(oneByRole(form, 'axis-name').value, /A5/u)

  oneByRole(form, 'axis-name').value = '拱'
  oneByAction(env.handle.footer, 'save').dispatch('click')
  await settle()
  const patch = JSON.parse(env.calls.find((call) => call.method === 'PATCH').body)
  assert.deepEqual(patch, { name: '拱' })
})

test('DOM：删除先二次确认；取消不发请求，确认后 DELETE 并刷新列表', async () => {
  const env = await openDialog({ confirmResult: false })
  const list = oneByRole(env.root, 'axis-list')
  itemOf(list, 2).dispatch('click')
  oneByAction(env.handle.footer, 'delete').dispatch('click')
  await settle()
  assert.equal(env.confirmCalls.length, 1)
  assert.match(env.confirmCalls[0].message, /#2/u)
  assert.equal(env.confirmCalls[0].tone, 'danger')
  assert.equal(env.calls.filter((call) => call.method === 'DELETE').length, 0, '取消后不能删除')

  // 第二次确认。
  const env2 = await openDialog({ confirmResult: true })
  const list2 = oneByRole(env2.root, 'axis-list')
  itemOf(list2, 2).dispatch('click')
  oneByAction(env2.handle.footer, 'delete').dispatch('click')
  await settle()
  const deletes = env2.calls.filter((call) => call.method === 'DELETE')
  assert.equal(deletes.length, 1)
  assert.equal(deletes[0].url, '/api/struct/axes/2')
  assert.equal(env2.refreshCalls.length, 1)
  assert.equal(itemOf(oneByRole(env2.root, 'axis-list'), 2), undefined, '删除后列表不再有 #2')
  assert.equal(env2.notifications.at(-1).message, t('struct.axesEdit.deleted', { id: 2 }))
})

test('DOM：读取列表失败显示服务端原文，不抛', async () => {
  const env = await openDialog({
    getFailure: { ok: false, error: { message: 'document-missing：还没有打开文档' } },
  })
  assert.match(oneByRole(env.root, 'status').textContent, /document-missing/u)
  assert.equal(env.handle.errors.at(-1), 'document-missing：还没有打开文档')
})
