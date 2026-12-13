/**
 * 二维选择服务（`bio.selection.v1`）的纯逻辑测试。
 *
 * 钉住契约里最容易退化的几条：
 *  - 空选择快照形状与固定文案；
 *  - `label` 是 `种类#id`（未知 kind 用原文）；
 *  - `ids ≤ 500`、`items ≤ 50` 截断并置 `truncated`；
 *  - 同值不重复通知、`revision` 单调；
 *  - `dispose` 后不再通知；
 *  - editor 缺失 / `getEditor` 抛错时 `get()` 仍返回空快照（永不抛）。
 */

import assert from 'node:assert/strict'
import { test } from 'node:test'

import {
  BIO_SELECTION_SERVICE_ID,
  SELECTION_DOMAIN,
  createSelectionService,
  labelOfEntity,
} from '../selection-service.js'

/** 最小 editor 替身：`entities` + `selection: Set<id>`。 */
function editorOf(entities, selected) {
  return { entities, selection: new Set(selected) }
}

function serviceOf(editor) {
  return createSelectionService({ getEditor: () => editor })
}

test('服务 id 与领域：bio.selection.v1 / 2d', () => {
  assert.equal(BIO_SELECTION_SERVICE_ID, 'bio.selection.v1')
  assert.equal(SELECTION_DOMAIN, '2d')
})

test('空选择：固定空快照，get() 不返回 null', () => {
  const service = serviceOf(editorOf([], []))
  assert.deepEqual(service.get(), {
    domain: '2d',
    revision: 0,
    count: 0,
    ids: [],
    items: [],
    faces: [],
    summary: '未选中任何对象',
  })
})

test('单选：count/ids/items/label/summary 一致', () => {
  const entities = [
    { id: 3, kind: 'rectangle' },
    { id: 5, kind: 'line' },
  ]
  const service = serviceOf(editorOf(entities, [3]))
  const snapshot = service.get()
  assert.equal(snapshot.count, 1)
  assert.deepEqual(snapshot.ids, [3])
  assert.deepEqual(snapshot.items, [{ id: 3, kind: 'rectangle', label: '矩形#3' }])
  assert.deepEqual(snapshot.faces, [])
  assert.equal(snapshot.summary, '已选中 1 个图元：矩形#3')
})

test('多选：按选择顺序给 label，summary 用顿号连接', () => {
  const entities = [
    { id: 3, kind: 'rectangle' },
    { id: 5, kind: 'line' },
    { id: 7, kind: 'circle' },
  ]
  const service = serviceOf(editorOf(entities, [3, 5]))
  const snapshot = service.get()
  assert.equal(snapshot.count, 2)
  assert.deepEqual(snapshot.ids, [3, 5])
  assert.deepEqual(
    snapshot.items.map((item) => item.label),
    ['矩形#3', '直线#5'],
  )
  assert.equal(snapshot.summary, '已选中 2 个图元：矩形#3、直线#5')
})

test('summary 只列 3 条，超出用“等 N 个”', () => {
  const entities = [1, 2, 3, 4].map((id) => ({ id, kind: 'line' }))
  const service = serviceOf(editorOf(entities, [1, 2, 3, 4]))
  const snapshot = service.get()
  assert.equal(snapshot.summary, '已选中 4 个图元：直线#1、直线#2、直线#3等 4 个')
})

test('截断：ids ≤ 500、items ≤ 50，truncated:true 且 count 与 ids 一致', () => {
  const entities = []
  const selected = []
  for (let id = 1; id <= 600; id += 1) {
    entities.push({ id, kind: 'line' })
    selected.push(id)
  }
  const service = serviceOf(editorOf(entities, selected))
  const snapshot = service.get()
  assert.equal(snapshot.ids.length, 500)
  assert.equal(snapshot.items.length, 50)
  assert.equal(snapshot.count, snapshot.ids.length)
  assert.equal(snapshot.truncated, true)
  assert.equal(snapshot.ids[0], 1)
  assert.equal(snapshot.ids[499], 500)
  assert.equal(snapshot.items[49].id, 50)
  assert.match(snapshot.summary, /^已选中 500 个图元：直线#1、直线#2、直线#3等 500 个$/)
})

test('同值不重复通知：内容不变 revision 不动，变化才 +1', () => {
  const editor = editorOf([{ id: 1, kind: 'line' }, { id: 2, kind: 'circle' }], [])
  const service = serviceOf(editor)
  const received = []
  service.subscribe((snapshot) => received.push(snapshot))

  service.notifyChanged()
  assert.equal(received.length, 0, '空 → 空不应通知')

  editor.selection = new Set([1])
  service.notifyChanged()
  assert.equal(received.length, 1)
  assert.equal(received[0].revision, 1)
  assert.equal(received[0].summary, '已选中 1 个图元：直线#1')

  // 同值第二次：不通知，revision 不变。
  service.notifyChanged()
  assert.equal(received.length, 1)
  assert.equal(service.get().revision, 1)

  editor.selection = new Set([1, 2])
  service.notifyChanged()
  assert.equal(received.length, 2)
  assert.equal(received[1].revision, 2)
})

test('退订后不再收到通知', () => {
  const editor = editorOf([{ id: 1, kind: 'line' }], [])
  const service = serviceOf(editor)
  let calls = 0
  const off = service.subscribe(() => {
    calls += 1
  })
  editor.selection = new Set([1])
  service.notifyChanged()
  assert.equal(calls, 1)
  off()
  off() // 幂等
  editor.selection = new Set([])
  service.notifyChanged()
  assert.equal(calls, 1)
})

test('dispose：清空监听，之后 notifyChanged 是 no-op', () => {
  const editor = editorOf([{ id: 1, kind: 'line' }], [])
  const service = serviceOf(editor)
  let calls = 0
  service.subscribe(() => {
    calls += 1
  })
  service.dispose()
  editor.selection = new Set([1])
  service.notifyChanged()
  assert.equal(calls, 0)
  // 服务对象还在；get() 仍可用（消费者可能缓存了引用），只是不再通知。
  assert.equal(service.get().count, 1)
})

test('get() 永不抛：editor 缺失 / getEditor 抛错都给空快照', () => {
  for (const getEditor of [
    () => null,
    () => undefined,
    () => {
      throw new Error('视口未就绪')
    },
  ]) {
    const service = createSelectionService({ getEditor })
    const snapshot = service.get()
    assert.deepEqual(snapshot, {
      domain: '2d',
      revision: 0,
      count: 0,
      ids: [],
      items: [],
      faces: [],
      summary: '未选中任何对象',
    })
  }
  // 选择集形状坏掉也不抛。
  const broken = createSelectionService({
    getEditor: () => ({ entities: 'nope', selection: 42 }),
  })
  assert.equal(broken.get().summary, '未选中任何对象')
})

test('label 生成：未知 kind 用原文、没有 kind 退回 #id、找不到图元只给 id', () => {
  assert.equal(labelOfEntity({ id: 9, kind: 'spline' }), 'spline#9')
  assert.equal(labelOfEntity({ id: 9 }), '#9')
  assert.equal(labelOfEntity(null), '')

  const service = serviceOf(editorOf([{ id: 1, kind: 'line' }], [1, 99]))
  const snapshot = service.get()
  assert.deepEqual(snapshot.items, [
    { id: 1, kind: 'line', label: '直线#1' },
    { id: 99 },
  ])
  assert.equal(snapshot.summary, '已选中 2 个图元：直线#1、#99')
})

test('每次 get() 现算：editor.selection 改变后无需 notify 也能读到新值', () => {
  const editor = editorOf([{ id: 1, kind: 'line' }], [])
  const service = serviceOf(editor)
  assert.equal(service.get().count, 0)
  editor.selection = new Set([1])
  assert.equal(service.get().count, 1)
  assert.equal(service.get().revision, 0, '没 notify 时 revision 不自己跳')
})
