/**
 * Link 属性库对话框 DOM 替身测试：左列表 / 右表单 / 新建 / 修改 / 删除，
 * 以及线性、coupled-linear、gap 的字段显示和保存 payload。
 *
 * 宿主尚未桥接 `/api/struct/definitions/link-property` 时，由命令禁用 +
 * `no-source` 提示兜底；这里用内存数据源验证前端结构与校验。
 */
import assert from 'node:assert/strict'
import { test } from 'node:test'

import { setLocale } from '../i18n.js'
import {
  LINK_PROPERTY_DIALOG_ID,
  canEditLinkProperty,
  openLinkPropertyDialog,
} from '../link-property-dialog.js'
import { createStubDocument, findByClass } from './dom-stub.js'

setLocale('zh-CN')

function flush(milliseconds = 0) {
  return new Promise((resolve) => setTimeout(resolve, milliseconds))
}

function byClass(root, className) {
  const found = findByClass(root, className)
  assert.equal(found.length, 1, `期望恰好一个 .${className}，实际 ${found.length}`)
  return found[0]
}

function typeInto(element, value) {
  element.value = value
  element.dispatch('input')
}

function choose(element, value) {
  element.value = value
  element.dispatch('change')
}

function toggle(element, checked) {
  element.checked = checked
  element.dispatch('change')
}

function createDialogHost(doc) {
  const opened = []
  function openDialog(options) {
    const root = doc.createElement('div')
    const body = doc.createElement('div')
    const footer = doc.createElement('footer')
    root.append(body, footer)
    let closed = false
    const handle = {
      root,
      body,
      footer,
      setTitleSuffix() {},
      close() {
        if (closed) return
        if (typeof options.onBeforeClose === 'function' && options.onBeforeClose() === false) return
        closed = true
        options.onClose?.()
      },
    }
    const record = { options, handle, isClosed: () => closed }
    opened.push(record)
    return handle
  }
  return { openDialog, opened, last: () => opened[opened.length - 1] }
}

function createSource(initial) {
  let nextId = 100
  const state = { linkProperties: structuredClone(initial) }
  const calls = { definitions: 0, saveLinkProperty: [], onSaved: 0 }
  return {
    state,
    calls,
    async definitions() {
      calls.definitions += 1
      return { ok: true, definitions: { linkProperties: structuredClone(state.linkProperties) } }
    },
    async saveLinkProperty(payload) {
      calls.saveLinkProperty.push(structuredClone(payload))
      if (payload.action === 'delete') {
        state.linkProperties = state.linkProperties.filter((item) => item.id !== payload.id)
        return { ok: true, id: payload.id }
      }
      if (payload.action === 'create') {
        const id = `linkprop-new-${String(nextId++)}`
        state.linkProperties.push({ ...payload.linkProperty, id })
        return { ok: true, id }
      }
      const index = state.linkProperties.findIndex((item) => item.id === payload.id)
      if (index >= 0) state.linkProperties[index] = { ...payload.linkProperty, id: payload.id }
      return { ok: true, id: payload.id }
    },
  }
}

function linearProperty() {
  return {
    id: 'linkprop-1',
    name: '线性弹簧',
    type: 'linear',
    directions: {
      U1: { effectiveStiffness: 1000 },
      U2: { effectiveStiffness: 0 },
      U3: { effectiveStiffness: 1e6 },
      R1: { effectiveStiffness: 0 },
      R2: { effectiveStiffness: 0 },
      R3: { effectiveStiffness: 0 },
    },
  }
}

function makeApi(doc, source) {
  const host = createDialogHost(doc)
  const notifications = []
  const statuses = []
  return {
    host,
    notifications,
    statuses,
    api: {
      openDialog: host.openDialog,
      notify(message, kind) {
        notifications.push({ message, kind })
      },
      setStatus(text) {
        statuses.push(text)
      },
      structWorkbench: source,
    },
  }
}

test('Link 属性对话框：列表显示已有属性，选中后载入字段；编辑后保存 update payload', async () => {
  const doc = createStubDocument()
  const source = createSource([linearProperty()])
  const { api } = makeApi(doc, source)
  const handle = openLinkPropertyDialog(api, { source })
  assert.equal(handle !== undefined, true)
  await flush()

  assert.equal(findByClass(handle.root, 'lp-list-item').length, 1)
  assert.match(handle.root.textContent, /线性弹簧/)
  assert.equal(byClass(handle.root, 'lp-name').value, '线性弹簧')
  assert.equal(byClass(handle.root, 'lp-type').value, 'linear')
  assert.equal(byClass(handle.root, 'lp-direction-U1-effectiveStiffness').value, '1000')
  assert.equal(byClass(handle.root, 'lp-direction-U1-fixed').checked, false)

  typeInto(byClass(handle.root, 'lp-direction-U1-effectiveStiffness'), '2500')
  toggle(byClass(handle.root, 'lp-direction-U2-fixed'), true)
  byClass(handle.root, 'defs-apply').dispatch('click')
  await flush()

  const payload = source.calls.saveLinkProperty.at(-1)
  assert.equal(payload.action, 'update')
  assert.equal(payload.id, 'linkprop-1')
  assert.equal(payload.linkProperty.directions.U1.effectiveStiffness, 2500)
  assert.equal(payload.linkProperty.directions.U2.fixed, true)
  assert.equal(payload.linkProperty.name, '线性弹簧')
})

test('Link 属性对话框：新建 linear 属性（默认 6 方向全 0 → 至少一个非零）并保存', async () => {
  const doc = createStubDocument()
  const source = createSource([linearProperty()])
  const { api } = makeApi(doc, source)
  const handle = openLinkPropertyDialog(api, { source })
  await flush()

  byClass(handle.root, 'defs-new').dispatch('click')
  await flush()
  assert.equal(byClass(handle.root, 'lp-name').value, '')
  // 新草稿全 0：不能提交。
  assert.equal(byClass(handle.root, 'defs-apply').disabled, true)
  typeInto(byClass(handle.root, 'lp-name'), '新线性')
  typeInto(byClass(handle.root, 'lp-direction-U3-effectiveStiffness'), '5e5')
  assert.equal(byClass(handle.root, 'defs-apply').disabled, false)
  byClass(handle.root, 'defs-apply').dispatch('click')
  await flush()

  const payload = source.calls.saveLinkProperty.at(-1)
  assert.equal(payload.action, 'create')
  assert.equal(payload.linkProperty.name, '新线性')
  assert.equal(payload.linkProperty.type, 'linear')
  assert.equal(payload.linkProperty.directions.U3.effectiveStiffness, 5e5)
  assert.equal(payload.linkProperty.directions.U1.effectiveStiffness, 0)
  assert.match(handle.root.textContent, /新线性/)
})

test('Link 属性对话框：coupled-linear 显示 6×6 矩阵并校验对称；gap 显示必填字段', async () => {
  const doc = createStubDocument()
  const source = createSource([])
  const { api } = makeApi(doc, source)
  const handle = openLinkPropertyDialog(api, { source })
  await flush()

  byClass(handle.root, 'defs-new').dispatch('click')
  await flush()
  typeInto(byClass(handle.root, 'lp-name'), '耦合')
  choose(byClass(handle.root, 'lp-type'), 'coupled-linear')
  assert.equal(findByClass(handle.root, 'lp-coupledStiffness').length, 1)
  assert.equal(findByClass(handle.root, 'lp-coupledStiffness').length > 0, true)
  // 缺少矩阵 → 不可提交。
  assert.equal(byClass(handle.root, 'defs-apply').disabled, true)
  const matrix = Array.from({ length: 36 }, (_, index) => (index % 7 === 0 ? '1e6' : '0'))
  typeInto(findByClass(handle.root, 'lp-coupledStiffness')[0], matrix.join(' '))
  // 不对称：写入一个只改一侧的元素。
  const asymmetric = matrix.slice()
  asymmetric[1] = '10'
  typeInto(findByClass(handle.root, 'lp-coupledStiffness')[0], asymmetric.join(' '))
  await flush()
  assert.match(handle.root.textContent, /必须对称/)
  assert.equal(byClass(handle.root, 'defs-apply').disabled, true)
  typeInto(findByClass(handle.root, 'lp-coupledStiffness')[0], matrix.join(' '))
  assert.equal(byClass(handle.root, 'defs-apply').disabled, false)

  // 切到 gap：每个启用方向显示 stiffness / opening，未填不能保存。
  choose(byClass(handle.root, 'lp-type'), 'gap')
  assert.equal(findByClass(handle.root, 'lp-direction-U1-stiffness').length, 1)
  assert.equal(findByClass(handle.root, 'lp-direction-U1-opening').length, 1)
  assert.equal(byClass(handle.root, 'defs-apply').disabled, true)
  for (const dof of ['U1', 'U2', 'U3', 'R1', 'R2', 'R3']) {
    typeInto(byClass(handle.root, `lp-direction-${dof}-stiffness`), '1e5')
    typeInto(byClass(handle.root, `lp-direction-${dof}-opening`), '0.001')
  }
  assert.equal(byClass(handle.root, 'defs-apply').disabled, false)
  byClass(handle.root, 'defs-apply').dispatch('click')
  await flush()
  const payload = source.calls.saveLinkProperty.at(-1)
  assert.equal(payload.action, 'create')
  assert.equal(payload.linkProperty.type, 'gap')
  assert.equal(payload.linkProperty.directions.U1.stiffness, 1e5)
  assert.equal(payload.linkProperty.directions.U1.opening, 0.001)
  // gap 草稿没有耦合矩阵字段；仍不写 coupledStiffness。
  assert.equal('coupledStiffness' in payload.linkProperty, false)
})

test('Link 属性对话框：删除走 confirm，向宿主发 delete；宿主无 saveLinkProperty 时明确报错', async () => {
  const doc = createStubDocument()
  const source = createSource([linearProperty()])
  const asked = []
  const { api } = makeApi(doc, source)
  api.ui = { confirm: (message) => (asked.push(message), true) }
  const handle = openLinkPropertyDialog(api, { source, confirm: (message) => (asked.push(message), true) })
  await flush()
  byClass(handle.root, 'defs-delete').dispatch('click')
  await flush()
  assert.equal(asked.length, 1)
  assert.match(asked[0], /线性弹簧/)
  assert.equal(source.calls.saveLinkProperty.at(-1).action, 'delete')
  assert.equal(source.state.linkProperties.length, 0)

  const notifications = []
  const missing = openLinkPropertyDialog(
    { openDialog: () => undefined, notify: (message, kind) => notifications.push({ message, kind }) },
    { source: { definitions: async () => ({ ok: true, definitions: {} }) } },
  )
  assert.equal(missing, undefined)
  assert.match(notifications.at(-1).message, /saveLinkProperty|link-property/)
  assert.equal(notifications.at(-1).kind, 'error')
})

test('Link 属性对话框：关闭未保存的修改会确认；对话框 id 稳定', async () => {
  const doc = createStubDocument()
  const source = createSource([linearProperty()])
  const { api, host } = makeApi(doc, source)
  let confirmCalled = 0
  const handle = openLinkPropertyDialog(api, {
    source,
    confirm: () => {
      confirmCalled += 1
      return false
    },
  })
  await flush()
  assert.equal(host.last().options.id, LINK_PROPERTY_DIALOG_ID)
  typeInto(byClass(handle.root, 'lp-name'), '改名')
  handle.close()
  assert.equal(confirmCalled, 1)
  assert.equal(host.last().isClosed(), false)
})

test('Link 属性能力检查：宿主需同时提供 definitions 与 saveLinkProperty', () => {
  assert.equal(canEditLinkProperty(undefined), false)
  assert.equal(canEditLinkProperty({ definitions: async () => ({}) }), false)
  assert.equal(
    canEditLinkProperty({
      definitions: async () => ({}),
      saveLinkProperty: async () => ({ ok: true }),
    }),
    true,
  )
})
