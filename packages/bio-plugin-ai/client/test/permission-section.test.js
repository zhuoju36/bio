/**
 * 设置页「AI 项目权限」分区的接线（ADR-0084）：项目可选、夹具禁用、切换即保存。
 */
import assert from 'node:assert/strict'
import { test } from 'node:test'

import { createAiPermissionSection } from '../permission-section.js'
import { createStubDocument, flush } from './dom-stub.js'

function fakeUi(doc) {
  const selects = []
  const cards = []
  const fields = []
  const handle = (element) => ({ element, destroy() {} })
  const ui = {
    Card(props) {
      const card = handle(doc.createElement('div'))
      card.body = doc.createElement('div')
      card.element.append(card.body)
      card.props = props
      cards.push(card)
      return card
    },
    Field(props) {
      const field = handle(doc.createElement('div'))
      field.props = props
      fields.push(field)
      return field
    },
    Select(props) {
      const select = handle(doc.createElement('select'))
      select.props = props
      select.element.value = props.value
      selects.push(select)
      return select
    },
    StatusChip(props) {
      const chip = handle(doc.createElement('span'))
      chip.props = props
      chip.element.textContent = props.text
      return chip
    },
  }
  return { ui, selects, cards, fields }
}

function fakePermission(initial) {
  let state = { ...initial }
  const listeners = new Set()
  const setLevels = []
  return {
    setLevels,
    permission: {
      snapshot: () => ({ ...state }),
      subscribe(handler) {
        listeners.add(handler)
        return () => listeners.delete(handler)
      },
      async refresh() {
        return { ...state }
      },
      async setLevel(level) {
        setLevels.push(level)
        state = { ...state, level, persisted: true }
        for (const listener of [...listeners]) listener({ ...state })
        return { ...state }
      },
    },
    update(next) {
      state = { ...state, ...next }
      for (const listener of [...listeners]) listener({ ...state })
    },
  }
}

test('项目分区：显示当前项目、级别下拉；改变级别调用保存', async () => {
  const doc = createStubDocument()
  const container = doc.createElement('div')
  const { ui, selects, cards } = fakeUi(doc)
  const { permission, setLevels } = fakePermission({
    loaded: true,
    projectId: 'p1',
    kind: 'project',
    level: 'edit',
    canSetLevel: true,
    persisted: false,
  })
  const section = createAiPermissionSection({
    permission,
    getWorkspace: () => ({ id: 'p1', name: '项目一' }),
  })
  const dispose = section.render(container, { ui })
  await flush()

  assert.equal(cards.length, 1)
  assert.match(cards[0].props.title, /项目一/)
  assert.equal(selects.length, 1)
  assert.equal(selects[0].props.value, 'edit')
  assert.equal(selects[0].props.options.length, 3)
  assert.equal(selects[0].props.options.some((option) => option.value === 'project'), true)
  assert.equal(selects[0].element.dataset.role, 'ai-permission-level')

  selects[0].props.onChange('project')
  await flush()
  assert.deepEqual(setLevels, ['project'])
  assert.equal(selects[1].props.value, 'project')
  dispose()
})

test('夹具分区：禁用（不画级别下拉），显示原因与默认 L1', async () => {
  const doc = createStubDocument()
  const container = doc.createElement('div')
  const { ui, selects, cards } = fakeUi(doc)
  const { permission } = fakePermission({
    loaded: true,
    projectId: 'portal-frame',
    kind: 'fixture',
    level: 'edit',
    canSetLevel: false,
    reason: '演示夹具不是磁盘项目',
    persisted: false,
  })
  const section = createAiPermissionSection({
    permission,
    getWorkspace: () => ({ id: 'portal-frame', name: '门式刚架' }),
  })
  const dispose = section.render(container, { ui })
  await flush()

  assert.equal(selects.length, 0)
  assert.equal(cards.length, 1)
  assert.match(cards[0].props.title, /演示夹具/)
  assert.match(cards[0].props.description, /演示夹具不是磁盘项目/)
  assert.equal(cards[0].props.actions.textContent, 'L1 安全编辑（默认）')
  dispose()
})
