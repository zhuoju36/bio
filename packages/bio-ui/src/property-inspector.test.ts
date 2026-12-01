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

/* ─────────────── P330：可编辑 / 校验 / 脏值 / 分组 / 焦点滚动 ─────────────── */

test('PropertyInspector：可编辑行写出 unit/step/min/max 属性，change 提交一次', () => {
  const doc = new StubDocument()
  const changes: Array<[string, unknown]> = []
  const view = PropertyInspector(
    {
      groups: [
        {
          id: 'g',
          rows: [
            {
              id: 'depth',
              label: '高度',
              value: 600,
              unit: 'mm',
              kind: 'number',
              min: 100,
              max: 2000,
              step: 10,
              onChange: (value, row) => changes.push([row.id, value]),
            },
          ],
        },
      ],
    },
    options(doc),
  )
  mount(doc, view)
  const input = byClass(rowOf(view.element, 'depth'), 'bio-ui-inspector-input')[0]
  assert.ok(input)
  const native = stub(input) as unknown as HTMLInputElement
  assert.equal(native.min, '100')
  assert.equal(native.max, '2000')
  assert.equal(native.step, '10')
  assert.match(rowOf(view.element, 'depth').textContent ?? '', /mm/, '可编辑行也显示单位后缀')

  stub(input).value = '700'
  input.dispatch('change')
  assert.deepEqual(changes, [['depth', 700]], '一次 change 只提交一次')
  view.destroy()
})

test('PropertyInspector：草稿标脏、Esc 取消、Enter 提交、onDirtyChange 聚合', () => {
  const doc = new StubDocument()
  const changes: Array<[string, unknown]> = []
  const dirtyFlags: boolean[] = []
  const view = PropertyInspector(
    {
      groups: [
        {
          id: 'g',
          rows: [
            {
              id: 'note',
              label: '备注',
              value: '旧值',
              kind: 'text',
              onChange: (value, row) => changes.push([row.id, value]),
            },
          ],
        },
      ],
      onDirtyChange: (dirty) => dirtyFlags.push(dirty),
    },
    options(doc),
  )
  mount(doc, view)
  const input = byClass(rowOf(view.element, 'note'), 'bio-ui-inspector-input')[0]
  assert.ok(input)

  stub(input).value = '新'
  input.dispatch('input')
  assert.equal(view.isDirty(), true)
  assert.deepEqual(view.dirtyRowIds(), ['note'])
  assert.ok(rowOf(view.element, 'note').classList.contains('is-dirty'))
  assert.deepEqual(dirtyFlags, [true])
  assert.deepEqual(changes, [], '输入过程中不提交（只标脏）')

  input.dispatch('keydown', { key: 'Escape' })
  assert.equal(view.isDirty(), false)
  assert.equal(stub(input).value, '旧值', 'Esc 撤回上次提交值')
  assert.ok(!rowOf(view.element, 'note').classList.contains('is-dirty'))
  assert.deepEqual(dirtyFlags, [true, false])

  stub(input).value = '新'
  input.dispatch('input')
  input.dispatch('keydown', { key: 'Enter' })
  assert.deepEqual(changes, [['note', '新']], 'Enter 提交一条')
  assert.equal(view.isDirty(), false)
  assert.ok(!rowOf(view.element, 'note').classList.contains('is-dirty'), '提交后清脏')
  view.destroy()
})

test('PropertyInspector：行级校验失败不提交（零写入）、显示错误、保留草稿', () => {
  const doc = new StubDocument()
  const changes: Array<[string, unknown]> = []
  const view = PropertyInspector(
    {
      groups: [
        {
          id: 'g',
          rows: [
            {
              id: 'depth',
              label: '高度',
              value: 600,
              kind: 'number',
              validate: (value) => (Number(value) <= 0 ? '高度必须大于 0' : undefined),
              onChange: (value, row) => changes.push([row.id, value]),
            },
          ],
        },
      ],
    },
    options(doc),
  )
  mount(doc, view)
  const input = byClass(rowOf(view.element, 'depth'), 'bio-ui-inspector-input')[0]
  assert.ok(input)

  stub(input).value = '0'
  input.dispatch('change')
  assert.deepEqual(changes, [], '校验失败不调用 onChange（宿主因此零写入）')
  const row = rowOf(view.element, 'depth')
  assert.ok(row.classList.contains('is-invalid'))
  assert.equal(stub(input).value, '0', '失败时保留用户输入')
  assert.equal(input.getAttribute('aria-invalid'), 'true')
  const error = byClass(row, 'bio-ui-inspector-error')[0]
  assert.ok(error)
  assert.equal(error.getAttribute('role'), 'alert')
  assert.match(error.textContent ?? '', /高度必须大于 0/)
  assert.equal(input.getAttribute('aria-describedby'), error.id)
  assert.equal(view.isDirty(), true, '未提交的非法输入仍是草稿')
  assert.equal(view.commit('depth'), false, '显式 commit 同样被拒绝')

  stub(input).value = '800'
  input.dispatch('input')
  input.dispatch('change')
  assert.deepEqual(changes, [['depth', 800]], '改对后正常提交')
  assert.ok(!rowOf(view.element, 'depth').classList.contains('is-invalid'))
  view.destroy()
})

test('PropertyInspector：number 非数字 / 下限 / 上限都是行内错误，不提交', () => {
  const doc = new StubDocument()
  const changes: Array<[string, unknown]> = []
  const view = PropertyInspector(
    {
      groups: [
        {
          id: 'g',
          rows: [
            {
              id: 'n',
              label: '数量',
              value: 5,
              kind: 'number',
              min: 10,
              max: 20,
              onChange: (value, row) => changes.push([row.id, value]),
            },
          ],
        },
      ],
    },
    options(doc),
  )
  mount(doc, view)
  const input = byClass(rowOf(view.element, 'n'), 'bio-ui-inspector-input')[0]
  assert.ok(input)

  stub(input).value = 'abc'
  input.dispatch('change')
  assert.match(byClass(rowOf(view.element, 'n'), 'bio-ui-inspector-error')[0]?.textContent ?? '', /请输入数字/)

  stub(input).value = '3'
  input.dispatch('change')
  assert.match(byClass(rowOf(view.element, 'n'), 'bio-ui-inspector-error')[0]?.textContent ?? '', /不能小于 10/)

  stub(input).value = '30'
  input.dispatch('change')
  assert.match(byClass(rowOf(view.element, 'n'), 'bio-ui-inspector-error')[0]?.textContent ?? '', /不能大于 20/)

  stub(input).value = '15'
  input.dispatch('change')
  assert.deepEqual(changes, [['n', 15]])
  view.destroy()
})

test('PropertyInspector：select/checkbox 校验失败回滚到上次提交值', () => {
  const doc = new StubDocument()
  const changes: Array<[string, unknown]> = []
  const view = PropertyInspector(
    {
      groups: [
        {
          id: 'g',
          rows: [
            {
              id: 'mode',
              label: '模式',
              value: 'a',
              kind: 'select',
              options: [
                { value: 'a', label: 'A' },
                { value: 'b', label: 'B' },
              ],
              validate: (value) => (value === 'b' ? '暂不支持 B' : undefined),
              onChange: (value, row) => changes.push([row.id, value]),
            },
            {
              id: 'flag',
              label: '开关',
              value: false,
              kind: 'checkbox',
              validate: (value) => (value === true ? '不能打开' : undefined),
              onChange: (value, row) => changes.push([row.id, value]),
            },
          ],
        },
      ],
    },
    options(doc),
  )
  mount(doc, view)
  const select = byClass(rowOf(view.element, 'mode'), 'bio-ui-inspector-select')[0]
  const checkbox = byClass(rowOf(view.element, 'flag'), 'bio-ui-inspector-checkbox')[0]
  assert.ok(select)
  assert.ok(checkbox)

  stub(select).value = 'b'
  select.dispatch('change')
  assert.deepEqual(changes, [])
  assert.equal(stub(select).value, 'a', '失败后回滚到已提交值')
  assert.ok(rowOf(view.element, 'mode').classList.contains('is-invalid'))

  ;(stub(checkbox) as unknown as HTMLInputElement).checked = true
  checkbox.dispatch('change')
  assert.deepEqual(changes, [])
  assert.equal((stub(checkbox) as unknown as HTMLInputElement).checked, false, '失败后复选框回滚')
  view.destroy()
})

test('PropertyInspector：update 保留草稿 / 焦点 / 滚动位置', () => {
  const doc = new StubDocument()
  const view = PropertyInspector(
    {
      groups: [
        {
          id: 'g',
          rows: [{ id: 'note', label: '备注', value: '旧', kind: 'text' }],
        },
      ],
    },
    options(doc),
  )
  mount(doc, view)
  const root = view.element
  const host = root.parentNode as HTMLElement
  host.scrollTop = 120
  root.scrollTop = 30

  const input = byClass(rowOf(root, 'note'), 'bio-ui-inspector-input')[0]
  assert.ok(input)
  stub(input).value = '正在输入'
  input.dispatch('input')
  ;(input as unknown as { focus: () => void }).focus()
  assert.equal(doc.activeElement, stub(input))

  view.update({
    groups: [
      {
        id: 'g',
        rows: [{ id: 'note', label: '备注', value: '旧', kind: 'text' }],
      },
    ],
  })
  const nextInput = byClass(rowOf(root, 'note'), 'bio-ui-inspector-input')[0]
  assert.ok(nextInput)
  assert.notEqual(nextInput, input, 'update 会重建行（受控组件）')
  assert.equal(stub(nextInput).value, '正在输入', '草稿跨 update 保留')
  assert.equal(view.isDirty(), true)
  assert.equal(doc.activeElement, stub(nextInput), '焦点回到同一行的控件')
  assert.equal(host.scrollTop, 120, '祖先滚动位置保持')
  assert.equal(root.scrollTop, 30, '自身滚动位置保持')
  view.destroy()
})

test('PropertyInspector：跨列分组行 + 备注行 + 行尾动作', () => {
  const doc = new StubDocument()
  const activated: string[] = []
  const view = PropertyInspector(
    {
      groups: [
        {
          id: 'loads',
          rows: [{ id: 'head', label: '合计', value: 3, kind: 'readonly' }],
          subgroups: [
            {
              id: 'p1',
              title: '恒载',
              description: '自重',
              note: '被工况 恒载 引用',
              dataset: { role: 'load-group' },
              rows: [
                {
                  id: 'load-1',
                  label: '节点荷载',
                  value: '-10 kN',
                  kind: 'readonly',
                  action: {
                    label: '编辑',
                    id: 'edit-load',
                    onActivate: () => activated.push('load-1'),
                  },
                },
                {
                  id: 'load-2',
                  label: '框架荷载',
                  value: '-5 kN/m',
                  kind: 'readonly',
                  action: { label: '编辑', disabled: true, onActivate: () => activated.push('load-2') },
                },
              ],
            },
          ],
        },
      ],
    },
    options(doc),
  )
  mount(doc, view)
  const header = byClass(view.element, 'bio-ui-inspector-subgroup')[0]
  assert.ok(header)
  const headerCell = stub(header.firstChild)
  assert.equal(headerCell.tagName, 'TH')
  assert.equal(headerCell.getAttribute('scope'), 'colgroup', '分组行是跨列表头')
  assert.equal(headerCell.getAttribute('colspan'), '2', '分组行横跨两列')
  assert.equal((header.dataset as Record<string, string>).role, 'load-group', '分组行保留业务 data-*')
  assert.equal(header.textContent?.includes('恒载'), true)
  assert.equal(header.textContent?.includes('自重'), true)

  const note = byClass(view.element, 'bio-ui-inspector-note')[0]
  assert.ok(note)
  assert.match(note.textContent ?? '', /被工况 恒载 引用/)

  const buttons = byClass(view.element, 'bio-ui-inspector-action')
  assert.equal(buttons.length, 2)
  assert.equal(buttons[0]?.dataset.action, 'edit-load')
  buttons[0]?.dispatch('click')
  assert.deepEqual(activated, ['load-1'])
  buttons[1]?.dispatch('click')
  assert.deepEqual(activated, ['load-1'], '禁用按钮不触发')
  view.destroy()
})

test('PropertyInspector：commit(rowId)/cancel(rowId) 多行互不影响，能力标记可探测', () => {
  assert.equal(PropertyInspector.capabilities.editable, true)
  assert.equal(PropertyInspector.capabilities.validate, true)
  assert.equal(PropertyInspector.capabilities.subgroups, true)

  const doc = new StubDocument()
  const changes: Array<[string, unknown]> = []
  const view = PropertyInspector(
    {
      groups: [
        {
          id: 'g',
          rows: [
            { id: 'a', label: 'A', value: '1', kind: 'text', onChange: (v, r) => changes.push([r.id, v]) },
            { id: 'b', label: 'B', value: '2', kind: 'text', onChange: (v, r) => changes.push([r.id, v]) },
          ],
        },
      ],
    },
    options(doc),
  )
  mount(doc, view)
  const a = byClass(rowOf(view.element, 'a'), 'bio-ui-inspector-input')[0]
  const b = byClass(rowOf(view.element, 'b'), 'bio-ui-inspector-input')[0]
  assert.ok(a)
  assert.ok(b)
  stub(a).value = '1x'
  a.dispatch('input')
  stub(b).value = '2x'
  b.dispatch('input')
  assert.deepEqual(view.dirtyRowIds(), ['a', 'b'])
  assert.equal(view.commit('a'), true)
  assert.deepEqual(changes, [['a', '1x']])
  assert.equal(view.isDirty('a'), false)
  assert.equal(view.isDirty('b'), true)
  view.cancel('b')
  assert.equal(view.isDirty('b'), false)
  assert.equal(stub(b).value, '2')
  assert.equal(view.focusRow('a'), true)
  assert.equal(doc.activeElement, stub(a), 'focusRow 把焦点交给该行控件')
  assert.equal(view.focusRow('missing'), false)
  view.destroy()
})

test('PropertyInspector：Enter 后再派发 change 不产生第二次提交（一次编辑一条 undo）', () => {
  const doc = new StubDocument()
  const changes: Array<[string, unknown]> = []
  const view = PropertyInspector(
    {
      groups: [
        {
          id: 'g',
          rows: [
            {
              id: 'beta',
              label: 'β',
              value: 0,
              unit: '°',
              kind: 'number',
              onChange: (value, row) => changes.push([row.id, value]),
            },
          ],
        },
      ],
    },
    options(doc),
  )
  mount(doc, view)
  const input = byClass(rowOf(view.element, 'beta'), 'bio-ui-inspector-input')[0]
  assert.ok(input)
  stub(input).value = '90'
  input.dispatch('input')
  input.dispatch('keydown', { key: 'Enter' })
  input.dispatch('change')
  assert.deepEqual(changes, [['beta', 90]], '同值 change 被去重')

  // 真正改值再提交才产生第二条。
  stub(input).value = '45'
  input.dispatch('input')
  input.dispatch('change')
  assert.deepEqual(changes, [['beta', 90], ['beta', 45]])
  view.destroy()
})
