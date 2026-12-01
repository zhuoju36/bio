/**
 * PropertyInspector（P319）单测。
 *
 * 钉住迁移会依赖的五件事：
 *  1. 语义 `<table>` + 分组 caption + 可覆盖表头/业务 table 类名；
 *  2. 只读行的文本与单位后缀；
 *  3. text/number/select/checkbox 的提交值（number 空输入是 null）；
 *  4. 错误行 `aria-invalid` + `aria-describedby` + `role="alert"`；
 *  5. `update()` 换分组不换根节点、`destroy()` 清理。
 */
import assert from 'node:assert/strict'
import { test } from 'node:test'

import { PropertyInspector } from './property-inspector.ts'
import { StubDocument, allElements, byClass, stub } from './test-dom.ts'

function options(doc: StubDocument): { doc: Document } {
  return { doc: doc as unknown as Document }
}

function mount(doc: StubDocument, view: { element: HTMLElement }): void {
  doc.body.append(stub(view.element))
}

function rowOf(root: HTMLElement, id: string): ReturnType<typeof stub> {
  const row = byClass(root, 'bio-ui-inspector-row').filter(
    (element) => element.dataset.rowId === id,
  )[0]
  assert.ok(row, `找不到属性行 ${id}`)
  return row
}

test('PropertyInspector：分组/表头/只读值与单位、业务 table 类名', () => {
  const doc = new StubDocument()
  const view = PropertyInspector(
    {
      groups: [
        {
          id: 'geometry',
          title: '几何',
          rows: [
            { id: 'section', label: '截面', value: 'KL-1 300×600', readonly: true },
            { id: 'width', label: '宽度', value: 300, unit: 'mm', readonly: true },
            { id: 'empty', label: '材料', value: null, readonly: true },
          ],
        },
      ],
      tableClassName: 'bio-properties-table',
      ariaLabel: '属性',
    },
    options(doc),
  )
  mount(doc, view)
  assert.equal(view.element.getAttribute('role'), 'group')
  assert.equal(view.element.getAttribute('aria-label'), '属性')

  const table = byClass(view.element, 'bio-ui-inspector-table')[0]
  assert.ok(table)
  assert.equal(table.tagName, 'TABLE')
  assert.ok(table.classList.contains('bio-properties-table'), '业务定位类名落在 table 上')
  assert.match(table.textContent ?? '', /几何/)
  assert.match(table.textContent ?? '', /属性/)
  assert.match(table.textContent ?? '', /值/)

  assert.match(rowOf(view.element, 'section').textContent ?? '', /KL-1 300×600/)
  assert.match(rowOf(view.element, 'width').textContent ?? '', /300/)
  assert.match(rowOf(view.element, 'width').textContent ?? '', /mm/)
  assert.equal(rowOf(view.element, 'empty').textContent?.includes('—'), false, '空值不编造占位')
  view.destroy()
})

test('PropertyInspector：text/number/select/checkbox 提交值（number 空 → null）', () => {
  const doc = new StubDocument()
  const changes: Array<[string, unknown]> = []
  const view = PropertyInspector(
    {
      groups: [
        {
          id: 'edit',
          rows: [
            {
              id: 'name',
              label: '名称',
              value: '梁',
              kind: 'text',
              onChange: (value, row) => changes.push([row.id, value]),
            },
            {
              id: 'depth',
              label: '高度',
              value: 600,
              unit: 'mm',
              kind: 'number',
              min: 0,
              step: 10,
              onChange: (value, row) => changes.push([row.id, value]),
            },
            {
              id: 'material',
              label: '材料',
              value: 'C30',
              kind: 'select',
              options: [
                { value: 'C30', label: 'C30' },
                { value: 'C40', label: 'C40' },
              ],
              onChange: (value, row) => changes.push([row.id, value]),
            },
            {
              id: 'pinned',
              label: '固定',
              value: true,
              kind: 'checkbox',
              onChange: (value, row) => changes.push([row.id, value]),
            },
          ],
        },
      ],
    },
    options(doc),
  )
  mount(doc, view)

  const text = byClass(rowOf(view.element, 'name'), 'bio-ui-inspector-input')[0]
  assert.ok(text)
  stub(text).value = '柱'
  text.dispatch('keydown', { key: 'Enter' })
  assert.deepEqual(changes.at(-1), ['name', '柱'])

  const number = byClass(rowOf(view.element, 'depth'), 'bio-ui-inspector-input')[0]
  assert.ok(number)
  const numberInput = stub(number) as unknown as HTMLInputElement
  assert.equal(numberInput.type, 'number')
  assert.equal(numberInput.min, '0')
  assert.equal(numberInput.step, '10')
  stub(number).value = ''
  number.dispatch('change')
  assert.deepEqual(changes.at(-1), ['depth', null], '空输入是 null，不是 0')

  const select = byClass(rowOf(view.element, 'material'), 'bio-ui-inspector-select')[0]
  assert.ok(select)
  stub(select).value = 'C40'
  select.dispatch('change')
  assert.deepEqual(changes.at(-1), ['material', 'C40'])

  const checkbox = byClass(rowOf(view.element, 'pinned'), 'bio-ui-inspector-checkbox')[0]
  assert.ok(checkbox)
  ;(stub(checkbox) as unknown as HTMLInputElement).checked = false
  checkbox.dispatch('change')
  assert.deepEqual(changes.at(-1), ['pinned', false])
  view.destroy()
})

test('PropertyInspector：错误行 aria-invalid / aria-describedby / role=alert', () => {
  const doc = new StubDocument()
  const view = PropertyInspector(
    {
      groups: [
        {
          id: 'edit',
          rows: [
            {
              id: 'depth',
              label: '高度',
              value: 0,
              kind: 'number',
              error: '高度必须大于 0',
              hint: '单位 mm',
            },
          ],
        },
      ],
    },
    options(doc),
  )
  mount(doc, view)
  const row = rowOf(view.element, 'depth')
  assert.ok(row.classList.contains('is-invalid'))
  const input = byClass(row, 'bio-ui-inspector-input')[0]
  assert.ok(input)
  assert.equal(input.getAttribute('aria-invalid'), 'true')
  const error = byClass(row, 'bio-ui-inspector-error')[0]
  assert.ok(error)
  assert.equal(error.getAttribute('role'), 'alert')
  assert.equal(input.getAttribute('aria-describedby'), error.id)
  assert.match(row.textContent ?? '', /高度必须大于 0/)
  assert.match(row.textContent ?? '', /单位 mm/)
  view.destroy()
})

test('PropertyInspector：全局 onChange 兜底、update 不换根节点、destroy 清理', () => {
  const doc = new StubDocument()
  const changes: Array<[string, unknown]> = []
  const view = PropertyInspector(
    {
      groups: [
        { id: 'g1', title: '一', rows: [{ id: 'a', label: 'A', value: '1', kind: 'text' }] },
      ],
      onChange: (value, row) => changes.push([row.id, value]),
      className: 'biz-inspector',
    },
    options(doc),
  )
  mount(doc, view)
  const root = view.element
  assert.ok(root.classList.contains('biz-inspector'))

  const input = byClass(rowOf(root, 'a'), 'bio-ui-inspector-input')[0]
  assert.ok(input)
  stub(input).value = '2'
  input.dispatch('change')
  assert.deepEqual(changes.at(-1), ['a', '2'], '行没有 onChange 时走全局回调')

  view.update({
    groups: [
      { id: 'g2', title: '二', rows: [{ id: 'b', label: 'B', value: '—' }] },
    ],
    className: 'biz-b',
  })
  assert.equal(view.element, root)
  assert.ok(root.classList.contains('biz-b'))
  assert.ok(!root.classList.contains('biz-inspector'))
  assert.ok(root.classList.contains('bio-ui-inspector'))
  assert.match(root.textContent ?? '', /二/)
  assert.equal(byClass(root, 'bio-ui-inspector-table').length, 1)

  assert.ok(doc.getElementById('bio-ui.property-inspector') !== null)
  view.destroy()
  assert.equal(doc.getElementById('bio-ui.property-inspector'), null)
  assert.equal(allElements(doc.body).includes(stub(root)), false)
})
