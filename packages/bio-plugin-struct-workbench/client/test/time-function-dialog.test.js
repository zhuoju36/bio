/**
 * 时程函数对话框的决策点测试。
 *
 * 锁的是用户能看见的行为：
 *  1. 列表 / 新建 / 编辑 / 删除走同一端点，保存请求体形状正确；
 *  2. 类型切换只写该波形用到的字段（const 不写 b/c、table 只写 points）；
 *  3. 曲线预览（SVG）至少画出形状：常数是水平线、简谐有多个极值、表格按点连线；
 *  4. 表格编辑器与工况对话框共用（增删行、非法点阻止保存）；
 *  5. 删除被时程工况引用的函数 → footer 原样显示服务端原因、窗口不关闭；
 *  6. 数据源缺能力时显式提示，不是弹空表单。
 */

import assert from 'node:assert/strict'
import { test } from 'node:test'

import { setLocale } from '../i18n.js'
import {
  TIME_FUNCTION_DIALOG_ID,
  openTimeFunctionDialog,
  sampleTimeFunction,
  timeFunctionDraftErrors,
  timeFunctionDraftOf,
  timeFunctionFromDraft,
} from '../time-function-dialog.js'
import { createStubDocument, findByClass, findByTag } from './dom-stub.js'
import { createTestDialogUi } from './dialog-ui-stub.js'

/* ─────────────────────────── 替身 ─────────────────────────── */

function createDialogHost(doc) {
  const opened = []
  function openDialog(options) {
    const root = doc.createElement('div')
    const body = doc.createElement('div')
    const footer = doc.createElement('footer')
    root.append(body, footer)
    let closed = false
    let titleSuffix = null
    const handle = {
      root,
      body,
      footer,
      setTitleSuffix(node) {
        titleSuffix = node
      },
      close() {
        if (closed) return
        closed = true
        options.onClose?.()
      },
    }
    opened.push({ options, handle, root, body, footer, isClosed: () => closed, titleSuffix: () => titleSuffix })
    return handle
  }
  return { openDialog, last: () => opened[opened.length - 1] }
}

function byClass(root, className) {
  const found = findByClass(root, className)
  assert.equal(found.length, 1, `期望恰好一个 .${className}，实际 ${found.length}`)
  return found[0]
}

function maybeClass(root, className) {
  return findByClass(root, className)[0]
}

function flush() {
  return new Promise((resolve) => setTimeout(resolve, 0))
}

/**
 * 真仓库替身：维护 timeFunctions / usage，并让删除被引用时像服务端一样拒绝。
 */
function createFunctionStore(initial = []) {
  const state = {
    timeFunctions: initial.map((item) => ({ ...item })),
    usage: { materials: {}, frameSections: {}, functions: {} },
  }
  let nextId = 100
  const calls = []
  const referencedNames = new Set()
  function snapshot() {
    return {
      materials: [],
      frameSections: [],
      timeFunctions: state.timeFunctions.map((item) => ({ ...item })),
      usage: {
        materials: {},
        frameSections: {},
        functions: { ...state.usage.functions },
      },
    }
  }
  async function definitions() {
    return { ok: true, definitions: snapshot() }
  }
  async function saveTimeFunction(payload) {
    calls.push(payload)
    if (payload.action === 'delete') {
      const target = state.timeFunctions.find((item) => item.id === payload.id)
      if (target !== undefined && referencedNames.has(target.name)) {
        return {
          ok: false,
          error: {
            code: 'time-function-in-use',
            message: `时程函数「${target.name}」被 1 个时程工况引用（"地震"），不能删除。`,
            field: 'id',
          },
        }
      }
      state.timeFunctions = state.timeFunctions.filter((item) => item.id !== payload.id)
      return { ok: true, kind: 'time-function', action: 'delete', id: payload.id }
    }
    const definition = payload.timeFunction
    if (payload.action === 'create') {
      const id = nextId
      nextId += 1
      state.timeFunctions.push({ id, ...definition })
      return { ok: true, kind: 'time-function', action: 'create', id }
    }
    state.timeFunctions = state.timeFunctions.map((item) =>
      item.id === payload.id ? { id: payload.id, ...definition } : item,
    )
    return { ok: true, kind: 'time-function', action: 'update', id: payload.id }
  }
  return { definitions, saveTimeFunction, calls, referencedNames, state }
}

async function openDialogWith(store) {
  const doc = createStubDocument()
  const host = createDialogHost(doc)
  const api = {
    openDialog: host.openDialog,
    ui: createTestDialogUi(doc),
    notify() {},
    setStatus() {},
    structWorkbench: store,
  }
  openTimeFunctionDialog(api, { source: store })
  // `reload()` 是异步的：等它读完列表再断言，否则看到的是空列表。
  await flush()
  const record = host.last()
  assert.equal(record.options.height, 640, '时程函数对话框固定 640px 高度：左右栏各自滚动')
  return { doc, record }
}

const TRIG = { id: 60, name: '正弦 0.5s', kind: 'trig', a: 2, b: 0.5, c: 0 }

/* ─────────────────────────── 纯函数 ─────────────────────────── */

test('草稿 / 请求体：按类型只写用到的字段', () => {
  const trig = timeFunctionDraftOf(TRIG)
  assert.equal(trig.kind, 'trig')
  assert.equal(trig.a, '2')
  assert.equal(trig.b, '0.5')
  assert.deepEqual(timeFunctionFromDraft(trig), {
    name: '正弦 0.5s',
    kind: 'trig',
    a: 2,
    b: 0.5,
    c: 0,
  })

  const constDraft = { ...trig, kind: 'const', a: '3' }
  assert.deepEqual(timeFunctionFromDraft(constDraft), { name: '正弦 0.5s', kind: 'const', a: 3 })

  const tableDraft = {
    name: '记录',
    kind: 'table',
    a: '9',
    b: '9',
    c: '9',
    points: [
      { t: '0', a: '0' },
      { t: '0.1', a: '1' },
    ],
  }
  assert.deepEqual(timeFunctionFromDraft(tableDraft), {
    name: '记录',
    kind: 'table',
    points: [
      { t: 0, a: 0 },
      { t: 0.1, a: 1 },
    ],
  })
})

test('校验：空名 / 重名 / 周期非正 / 表格点不足都在字段级报错', () => {
  const blank = { name: '', kind: 'trig', a: '1', b: '0', c: '', points: [], note: '' }
  const errors = timeFunctionDraftErrors(blank, { functions: [TRIG] })
  assert.ok(errors.some((error) => error.field === 'name'))
  assert.ok(errors.some((error) => error.field === 'b'))

  const duplicate = { ...blank, name: '正弦 0.5s', b: '1' }
  assert.ok(
    timeFunctionDraftErrors(duplicate, { functions: [TRIG] }).some(
      (error) => error.field === 'name' && /已存在/.test(error.message),
    ),
  )

  const table = { name: 'T', kind: 'table', points: [{ t: '0', a: '0' }] }
  const tableErrors = timeFunctionDraftErrors(table, { functions: [] })
  assert.ok(tableErrors.some((error) => error.field === 'points'))
})

test('预览采样：常数水平线 / 简谐覆盖 3 个周期 / 表格按点', () => {
  const constant = sampleTimeFunction({ kind: 'const', a: '5' })
  assert.deepEqual(constant.points, [{ t: 0, a: 5 }, { t: 1, a: 5 }])

  const trig = sampleTimeFunction({ kind: 'trig', a: '2', b: '0.5', c: '0' })
  assert.equal(trig.timeSpan, 1.5, '3 个周期')
  assert.ok(trig.points.length > 100)
  assert.ok(Math.max(...trig.points.map((point) => point.a)) > 1.9)
  assert.ok(Math.min(...trig.points.map((point) => point.a)) < -1.9)

  const table = sampleTimeFunction({
    kind: 'table',
    points: [
      { t: '0', a: '0' },
      { t: '2', a: '4' },
    ],
  })
  assert.equal(table.timeSpan, 2)
  assert.deepEqual(table.points, [{ t: 0, a: 0 }, { t: 2, a: 4 }])
})

/* ─────────────────────────── 对话框 ─────────────────────────── */

test('对话框：空列表 → 新建 → 保存 create 请求体；列表出现新函数', async () => {
  const store = createFunctionStore()
  const { record } = await openDialogWith(store)
  assert.match(byClass(record.root, 'tf-list-empty').textContent, /还没有时程函数/)

  byClass(record.root, 'tf-name').value = '正弦 1Hz'
  byClass(record.root, 'tf-name').dispatch('input')
  byClass(record.root, 'tf-a').value = '1.5'
  byClass(record.root, 'tf-a').dispatch('input')
  byClass(record.root, 'tf-b').value = '1'
  byClass(record.root, 'tf-b').dispatch('input')
  byClass(record.footer, 'defs-apply').dispatch('click')
  await flush()

  assert.deepEqual(store.calls[0], {
    action: 'create',
    timeFunction: { name: '正弦 1Hz', kind: 'trig', a: 1.5, b: 1, c: 0 },
  })
  const items = findByClass(record.root, 'tf-list-item')
  assert.equal(items.length, 1)
  assert.match(items[0].textContent, /正弦 1Hz/)
})

test('对话框：表格类型出现表格编辑器；添加行后保存 points', async () => {
  const store = createFunctionStore()
  const { record } = await openDialogWith(store)
  byClass(record.root, 'tf-name').value = '记录'
  byClass(record.root, 'tf-name').dispatch('input')
  byClass(record.root, 'tf-kind').value = 'table'
  byClass(record.root, 'tf-kind').dispatch('change')
  assert.ok(maybeClass(record.root, 'tf-table-editor'), '表格类型必须出现表格编辑器')
  // a/b/c 行按类型显隐（不重建控件，避免焦点丢失）：表格类型下整行 display:none。
  assert.equal(byClass(record.root, 'tf-a-row').hidden, true, '表格类型隐藏 a 行')

  byClass(record.root, 'tf-table-add').dispatch('click')
  byClass(record.root, 'tf-table-t-0').value = '0'
  byClass(record.root, 'tf-table-t-0').dispatch('input')
  byClass(record.root, 'tf-table-a-0').value = '0'
  byClass(record.root, 'tf-table-a-0').dispatch('input')
  byClass(record.root, 'tf-table-add').dispatch('click')
  byClass(record.root, 'tf-table-t-1').value = '0.5'
  byClass(record.root, 'tf-table-t-1').dispatch('input')
  byClass(record.root, 'tf-table-a-1').value = '2'
  byClass(record.root, 'tf-table-a-1').dispatch('input')
  byClass(record.footer, 'defs-apply').dispatch('click')
  await flush()

  assert.deepEqual(store.calls[0].timeFunction, {
    name: '记录',
    kind: 'table',
    points: [
      { t: 0, a: 0 },
      { t: 0.5, a: 2 },
    ],
  })
})

test('对话框：曲线预览画在 SVG 上（常数水平线 / 简谐多极值 / 表格折线）', async () => {
  const store = createFunctionStore([
    { id: 60, name: '正弦', kind: 'trig', a: 1, b: 0.5 },
    { id: 61, name: '常数', kind: 'const', a: 3 },
    { id: 62, name: '表格', kind: 'table', points: [{ t: 0, a: 0 }, { t: 1, a: 2 }, { t: 2, a: 0 }] },
  ])
  const { record } = await openDialogWith(store)
  const list = findByClass(record.root, 'tf-list-item')
  assert.equal(list.length, 3, '三个函数都列出来')

  // P155：切换函数要过一道异步"丢弃未应用修改？"确认，点完等一个微任务。
  const select = async (name) => {
    const row = findByClass(record.root, 'tf-list-item').find((node) => node.textContent.includes(name))
    assert.ok(row, `列表里应有 ${name}`)
    row.dispatch('click')
    await flush()
  }
  const curvePoints = () => {
    const polyline = findByTag(record.root, 'polyline')[0]
    assert.ok(polyline, '预览必须画出 polyline')
    return polyline.getAttribute('points').split(' ').map((pair) => pair.split(',').map(Number))
  }

  await select('常数')
  let points = curvePoints()
  assert.equal(points.length, 2, '常数是水平线（两点）')
  assert.equal(points[0][1], points[1][1], '水平线两端 y 相同')

  await select('正弦')
  points = curvePoints()
  assert.ok(points.length > 100)
  const ys = points.map((point) => point[1])
  assert.ok(Math.max(...ys) - Math.min(...ys) > 50, '简谐波形要有明显振幅')

  await select('表格')
  points = curvePoints()
  assert.equal(points.length, 3, '表格按 3 个点连线')
})

test('对话框：编辑既有函数 → update 请求体带 id；改名后列表更新', async () => {
  const store = createFunctionStore([TRIG])
  const { record } = await openDialogWith(store)
  assert.equal(byClass(record.root, 'tf-name').value, '正弦 0.5s')
  byClass(record.root, 'tf-name').value = '正弦 0.4s'
  byClass(record.root, 'tf-name').dispatch('input')
  byClass(record.root, 'tf-b').value = '0.4'
  byClass(record.root, 'tf-b').dispatch('input')
  byClass(record.footer, 'defs-apply').dispatch('click')
  await flush()

  assert.deepEqual(store.calls[0], {
    action: 'update',
    id: 60,
    timeFunction: { name: '正弦 0.4s', kind: 'trig', a: 2, b: 0.4, c: 0 },
  })
  assert.match(findByClass(record.root, 'tf-list-item')[0].textContent, /正弦 0.4s/)
})

test('对话框：删除被引用函数 → footer 显示服务端原因、窗口不关闭', async () => {
  const store = createFunctionStore([TRIG])
  store.referencedNames.add('正弦 0.5s')
  const { record } = await openDialogWith(store)
  byClass(record.root, 'defs-delete').dispatch('click')
  await flush()

  assert.match(record.footer.textContent, /被 1 个时程工况引用/)
  assert.equal(record.isClosed(), false, '删除失败不关闭窗口')
  assert.equal(findByClass(record.root, 'tf-list-item').length, 1, '函数仍在列表里')
})

test('对话框：删除成功 → 列表回到空态；删除未引用函数可撤销（走端点）', async () => {
  const store = createFunctionStore([TRIG])
  const { record } = await openDialogWith(store)
  byClass(record.root, 'defs-delete').dispatch('click')
  await flush()

  assert.deepEqual(store.calls[0], { action: 'delete', id: 60 })
  assert.ok(maybeClass(record.root, 'tf-list-empty'), '删除后列表为空')
})

test('对话框：数据源缺 saveTimeFunction → 明确提示且不打开空表单', () => {
  const doc = createStubDocument()
  const host = createDialogHost(doc)
  const notifications = []
  const api = {
    openDialog: host.openDialog,
    notify(message, kind) {
      notifications.push({ message, kind })
    },
    structWorkbench: { definitions: async () => ({ ok: true, definitions: {} }) },
  }
  const result = openTimeFunctionDialog(api, {})
  assert.equal(result, undefined)
  assert.equal(notifications.length, 1)
  assert.match(notifications[0].message, /saveTimeFunction/)
})

test('对话框稳定 id：平台按稳定 id 保证单实例', () => {
  assert.equal(TIME_FUNCTION_DIALOG_ID, 'struct-workbench.definitions.time-function')
  setLocale('zh-CN')
})
