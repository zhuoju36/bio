/**
 * P2：属性面板 / 底栏表格走 `api.ui` 原语的测试。
 *
 * 这里用一份**契约替身**而不是真实 bio-ui 组件：客户端插件不依赖 bio-ui
 * （`api.ui` 是宿主注入的），测试要验证的是"插件按正确参数调用原语、把句柄
 * 根节点挂进正确的槽位、并在下一次绘制时销毁旧句柄"。真实原语的视觉/交互由
 * `bio-ui/src/primitives.test.ts` 与真机截图覆盖。
 *
 * 替身只实现插件真正用到的 API（element / update / destroy / 原生控件），
 * 插件一旦偷偷用了替身没有的能力，测试会以 TypeError 失败。
 */
import assert from 'node:assert/strict'
import { test } from 'node:test'

import { t } from '../i18n.js'
import { createPropertiesUi, renderProperties } from '../properties.js'
import { createTablesPanel } from '../tables.js'
import { createWorkbenchStore } from '../store.js'
import { renderDom } from '../vdom.js'
import { collectElements, createStubDocument } from './dom-stub.js'
import { sampleDocument, sampleLargeDocument } from './fixtures.js'

/* ── 原语替身 ─────────────────────────────────────────────── */

function textElement(doc, tag, className, text) {
  const element = doc.createElement(tag)
  if (className !== '') element.className = className
  if (text !== undefined) element.textContent = text
  return element
}

function createFakeUi() {
  /** 每次创建/更新记一行，便于断言"确实走了原语"。 */
  const calls = []
  const record = (name) => calls.push(name)

  const handle = (element, update, extra = {}) => ({
    element,
    update,
    destroy: () => element.remove(),
    ...extra,
  })

  const Button = (props = {}, options) => {
    record('Button')
    const doc = options.doc
    const element = doc.createElement('button')
    element.type = 'button'
    element.className = `bio-ui-btn bio-ui-btn--${props.variant ?? 'secondary'}`
    element.textContent = props.label ?? ''
    let onClick = props.onClick
    const listener = () => onClick?.()
    element.addEventListener('click', listener)
    return handle(element, (patch = {}) => {
      if (patch.label !== undefined) element.textContent = patch.label
      if (patch.disabled !== undefined) element.disabled = patch.disabled
      if (patch.onClick !== undefined) onClick = patch.onClick
    }, { ariaLabel: props.ariaLabel })
  }

  const IconButton = (props = {}, options) => {
    record('IconButton')
    const element = textElement(options.doc, 'button', 'bio-ui-btn', props.icon ?? '')
    element.setAttribute('aria-label', props.ariaLabel ?? '')
    return handle(element, () => {})
  }

  const Field = (props = {}, options) => {
    record('Field')
    const doc = options.doc
    const element = textElement(doc, 'div', 'bio-ui-field')
    const label = textElement(doc, 'label', 'bio-ui-field-label', props.label ?? '')
    const controlSlot = textElement(doc, 'div', 'bio-ui-field-control')
    const hint = textElement(doc, 'p', 'bio-ui-field-hint', props.hint ?? '')
    const error = textElement(doc, 'p', 'bio-ui-field-error', props.error ?? '')
    hint.hidden = props.hint === undefined
    error.hidden = props.error === undefined
    element.append(label, controlSlot, hint, error)
    return handle(
      element,
      (patch = {}) => {
        if (patch.label !== undefined) label.textContent = patch.label
        if (patch.hint !== undefined) {
          hint.textContent = patch.hint ?? ''
          hint.hidden = patch.hint === undefined || patch.hint === ''
        }
        if (patch.error !== undefined) {
          error.textContent = patch.error ?? ''
          error.hidden = patch.error === undefined || patch.error === ''
        }
      },
      { controlSlot },
    )
  }

  const TextInput = (props = {}, options) => {
    record('TextInput')
    const doc = options.doc
    const element = textElement(doc, 'div', 'bio-ui-input')
    const input = doc.createElement('input')
    input.className = 'bio-ui-input-control'
    input.value = props.value ?? ''
    input.dataset.invalid = 'false'
    input.addEventListener('input', () => props.onInput?.(input.value))
    element.append(input)
    return handle(element, (patch = {}) => {
      if (patch.value !== undefined) input.value = patch.value ?? ''
      if (patch.invalid !== undefined) input.dataset.invalid = patch.invalid ? 'true' : 'false'
      if (patch.disabled !== undefined) input.disabled = patch.disabled
    }, { input })
  }

  const Select = (props = {}, options) => {
    record('Select')
    const doc = options.doc
    const element = doc.createElement('select')
    element.className = 'bio-ui-select'
    let onChange = props.onChange
    const applyOptions = (items = []) => {
      element.replaceChildren()
      for (const item of items) {
        const option = doc.createElement('option')
        option.value = item.value
        option.textContent = item.label
        element.append(option)
      }
    }
    applyOptions(props.options)
    if (props.value !== undefined) element.value = props.value
    element.disabled = props.disabled === true
    element.addEventListener('change', () => onChange?.(element.value))
    return handle(element, (patch = {}) => {
      if (patch.options !== undefined) applyOptions(patch.options)
      if (patch.value !== undefined) element.value = patch.value ?? ''
      if (patch.disabled !== undefined) element.disabled = patch.disabled
      if (patch.onChange !== undefined) onChange = patch.onChange
    })
  }

  const Checkbox = (props = {}, options) => {
    record('Checkbox')
    const doc = options.doc
    const element = textElement(doc, 'label', 'bio-ui-checkbox')
    const input = doc.createElement('input')
    input.type = 'checkbox'
    input.checked = props.checked === true
    input.disabled = props.disabled === true
    if (props.ariaLabel !== undefined) input.setAttribute('aria-label', props.ariaLabel)
    const text = textElement(doc, 'span', 'bio-ui-checkbox-text', props.label ?? '')
    text.hidden = (props.label ?? '') === ''
    let onChange = props.onChange
    input.addEventListener('change', () => {
      input.checked = !input.checked
      onChange?.(input.checked)
    })
    element.append(input, text)
    return handle(
      element,
      (patch = {}) => {
        if (patch.checked !== undefined) input.checked = patch.checked
        if (patch.disabled !== undefined) input.disabled = patch.disabled
        if (patch.title !== undefined) input.title = patch.title
        if (patch.label !== undefined) {
          text.textContent = patch.label
          text.hidden = patch.label === ''
        }
        if (patch.onChange !== undefined) onChange = patch.onChange
      },
      { input },
    )
  }

  const Switch = (props = {}, options) => {
    record('Switch')
    const element = textElement(options.doc, 'button', 'bio-ui-switch', props.label ?? '')
    return handle(element, () => {})
  }

  const Section = (props = {}, options) => {
    record('Section')
    const doc = options.doc
    const element = textElement(doc, 'section', 'bio-ui-section')
    const title = textElement(doc, 'h2', 'bio-ui-section-title', props.title ?? '')
    const description = textElement(doc, 'p', 'bio-ui-section-desc', props.description ?? '')
    description.hidden = props.description === undefined
    const body = textElement(doc, 'div', 'bio-ui-section-body')
    element.append(title, description, body)
    return handle(
      element,
      (patch = {}) => {
        if (patch.title !== undefined) title.textContent = patch.title
        if (patch.description !== undefined) {
          description.textContent = patch.description ?? ''
          description.hidden = patch.description === undefined || patch.description === ''
        }
        if (patch.children !== undefined) body.replaceChildren(...(patch.children ?? []))
      },
      { body },
    )
  }

  const Card = (props = {}, options) => {
    record('Card')
    const doc = options.doc
    const element = textElement(doc, 'div', `bio-ui-card ${props.className ?? ''}`.trim())
    const title = textElement(doc, 'h3', 'bio-ui-card-title', props.title ?? '')
    const description = textElement(doc, 'p', 'bio-ui-card-desc', props.description ?? '')
    title.hidden = (props.title ?? '') === ''
    description.hidden = (props.description ?? '') === ''
    const body = textElement(doc, 'div', 'bio-ui-card-body')
    element.append(title, description, body)
    return handle(
      element,
      (patch = {}) => {
        if (patch.title !== undefined) {
          title.textContent = patch.title ?? ''
          title.hidden = (patch.title ?? '') === ''
        }
        if (patch.description !== undefined) {
          description.textContent = patch.description ?? ''
          description.hidden = (patch.description ?? '') === ''
        }
      },
      { body },
    )
  }

  const StatusChip = (props = {}, options) => {
    record('StatusChip')
    const element = textElement(options.doc, 'span', 'bio-ui-chip', props.text ?? '')
    return handle(element, (patch = {}) => {
      if (patch.text !== undefined) element.textContent = patch.text
    })
  }

  const FormRow = (props = {}, options) => {
    record('FormRow')
    const doc = options.doc
    const element = textElement(doc, 'div', 'bio-ui-form-row')
    const label = textElement(doc, 'label', 'bio-ui-form-row-label', props.label ?? '')
    const controlSlot = textElement(doc, 'div', 'bio-ui-form-row-control')
    if (props.control !== null && props.control !== undefined) controlSlot.append(props.control)
    element.append(label, controlSlot)
    return handle(
      element,
      (patch = {}) => {
        if (patch.label !== undefined) label.textContent = patch.label
        if (patch.control !== undefined) {
          controlSlot.replaceChildren()
          if (patch.control !== null && patch.control !== undefined) {
            controlSlot.append(patch.control)
          }
        }
      },
      { controlSlot },
    )
  }

  const Toolbar = (props = {}, options) => {
    record('Toolbar')
    const doc = options.doc
    const element = textElement(doc, 'div', `bio-ui-toolbar ${props.className ?? ''}`.trim())
    element.setAttribute('role', 'toolbar')
    element.replaceChildren(...(props.children ?? []))
    return handle(element, (patch = {}) => {
      if (patch.children !== undefined) element.replaceChildren(...(patch.children ?? []))
    })
  }

  const Spacer = (_props = {}, options) => {
    record('Spacer')
    return handle(textElement(options.doc, 'span', 'bio-ui-spacer'), () => {})
  }

  return {
    calls,
    ui: {
      Button,
      IconButton,
      Field,
      TextInput,
      Select,
      Checkbox,
      Switch,
      Card,
      Section,
      StatusChip,
      FormRow,
      Toolbar,
      Spacer,
    },
  }
}

function createTestApi(fakeUi, options = {}) {
  const fetchCalls = []
  return {
    ui: fakeUi.ui,
    injectStylesOnce: () => () => {},
    fetch: options.fetch ?? (async (url, init) => {
      fetchCalls.push({ url, init })
      return { ok: true, status: 200, json: async () => ({ ok: true }) }
    }),
    notify: () => {},
    fetchCalls,
  }
}

function flush() {
  return new Promise((resolve) => setTimeout(resolve, 0))
}

function fieldElement(root, field) {
  return collectElements(root, (element) => element.dataset?.field === field)[0]
}

function roleElement(root, role) {
  return collectElements(root, (element) => element.dataset?.role === role)[0]
}

/** 属性面板视图（原语路径需要 api.ui + ui.primitives 两样）。 */
function propertyView(overrides = {}) {
  const fakeUi = createFakeUi()
  const api = createTestApi(fakeUi, overrides.fetchOptions)
  const ui = createPropertiesUi(() => {})
  return {
    fakeUi,
    api,
    ui,
    view: {
      document: sampleDocument(),
      selection: { kind: 'member', id: 1 },
      api,
      ui,
      ...overrides,
    },
  }
}

/* ── 属性面板 ─────────────────────────────────────────────── */

test('属性（原语路径）：几何 / 物理 / 荷载三块同时可见，表格语义不变', () => {
  const { fakeUi, view } = propertyView()
  const root = renderDom(renderProperties(view), createStubDocument())

  // P313：标题 / 副标题已移除，不再为面板头建 Section。
  assert.equal(fakeUi.calls.includes('Section'), false, '不再渲染面板头 Section')
  assert.equal(fakeUi.calls.includes('Field'), false, '只读面板不再有 Field 编辑块')
  assert.equal(collectElements(root, (element) => element.className === 'bio-kv').length, 0)
  // P338：不再有标签页；三块同时可见。
  assert.equal(
    collectElements(
      root,
      (element) =>
        typeof element.className === 'string' &&
        element.className.split(/\s+/).includes('bio-properties-tab'),
    ).length,
    0,
  )
  assert.equal(collectElements(root, (element) => element.getAttribute('role') === 'tablist').length, 0)
  const blocks = collectElements(
    root,
    (element) => element.tagName === 'SECTION' && element.dataset?.block !== undefined,
  )
  assert.deepEqual(
    blocks.map((block) => block.dataset.block),
    ['geometry', 'physical', 'loads'],
  )
  const tables = collectElements(
    root,
    (element) =>
      typeof element.className === 'string' &&
      element.className.split(/\s+/).includes('bio-properties-table'),
  )
  assert.equal(tables.length, 2, '几何 / 物理各一张表；荷载块空态用 note（节点荷载不属于构件）')
  for (const table of tables) {
    assert.equal(table.tagName, 'TABLE')
    assert.match(table.textContent, /属性/)
    assert.match(table.textContent, /值/)
  }
  const geometryTable = tables[0]
  const rows = collectElements(geometryTable, (element) => element.tagName === 'TR')
  assert.ok(rows.length >= 4, `表头 + 至少 3 行，实际 ${rows.length}`)
  assert.match(root.textContent, new RegExp(t('workbench.section')))
  assert.match(root.textContent, /KL-1 300×600 #sec-10/)
  // 物理 / 荷载的内容与几何同时可见（不需要切标签）。
  assert.match(root.textContent, /C30（混凝土）/)
  assert.match(root.textContent, /30 GPa/)
  // 节点荷载锚结点（ADR-0057）：选中构件时荷载块如实空态。
  assert.match(root.textContent, /当前选择没有可显示的荷载/)
  // β / 偏心的值仍然可见，但只是文本（没有输入框）。
  assert.match(root.textContent, /β/)
  assert.match(root.textContent, /\d+°/)
  assert.equal(collectElements(root, (element) => element.tagName === 'INPUT').length, 0)
  assert.equal(
    collectElements(root, (element) => element.dataset?.action === 'goto-assign').length,
    0,
    '属性面板不再有去指定按钮',
  )
})


test('属性（原语路径）：无选中时用 Card 空态，原因逐字显示', () => {
  const { fakeUi, view } = propertyView({ selection: null })
  const root = renderDom(renderProperties(view), createStubDocument())
  assert.ok(fakeUi.calls.includes('Card'))
  assert.match(root.textContent, /未选中实体/)
  const card = collectElements(root, (element) =>
    typeof element.className === 'string' && element.className.includes('bio-ui-card'),
  )[0]
  assert.ok(card, '应渲染空态卡')
})

test('属性（原语路径）：只读——端部释放不再渲染复选框（锁定与否都一样）', () => {
  for (const locked of [false, true]) {
    const { view } = propertyView({ locked })
    const root = renderDom(renderProperties(view), createStubDocument())
    assert.equal(
      collectElements(root, (element) => element.dataset?.role === 'release-checkbox').length,
      0,
      '只读面板不得有释放复选框',
    )
  }
})


test('属性（原语路径）：只读——没有任何 TextInput 写入口', () => {
  const fakeUi = createFakeUi()
  const { view } = propertyView()
  const root = renderDom(renderProperties({ ...view, api: createTestApi(fakeUi) }), createStubDocument())
  assert.equal(fakeUi.calls.includes('TextInput'), false, '只读面板不创建 TextInput')
  assert.equal(collectElements(root, (element) => element.tagName === 'INPUT').length, 0)
})


test('属性（原语路径）：重绘后表格内容不变，面板头 Section 复用', () => {
  const { view } = propertyView()
  const document = createStubDocument()
  const first = renderDom(renderProperties(view), document)
  const firstTable = collectElements(
    first,
    (element) => typeof element.className === 'string' && element.className.includes('bio-properties-table'),
  )[0]
  assert.ok(firstTable)

  const second = renderDom(renderProperties(view), document)
  const secondTable = collectElements(
    second,
    (element) => typeof element.className === 'string' && element.className.includes('bio-properties-table'),
  )[0]
  assert.ok(secondTable)
  assert.equal(secondTable.textContent, firstTable.textContent)
  const firstHeader = collectElements(first, (element) =>
    typeof element.className === 'string' && element.className.includes('bio-ui-section'),
  )[0]
  const secondHeader = collectElements(second, (element) =>
    typeof element.className === 'string' && element.className.includes('bio-ui-section'),
  )[0]
  assert.equal(secondHeader, firstHeader, '面板头 Section 应复用')
})

test('属性（原语路径）：100k 构件首次建索引 O(n) 一次，之后选择切换走 Map', () => {
  const document = sampleLargeDocument(100000)
  const fakeUi = createFakeUi()
  const api = createTestApi(fakeUi)
  const ui = createPropertiesUi(() => {})
  const view = { document, selection: { kind: 'member', id: 99999 }, api, ui }
  const stub = createStubDocument()

  const started = performance.now()
  renderDom(renderProperties(view), stub)
  const first = performance.now() - started

  const loopStart = performance.now()
  for (let index = 0; index < 5; index += 1) renderDom(renderProperties(view), stub)
  const average = (performance.now() - loopStart) / 5

  // 首次要建 10 万个 id 的索引；之后每次只做 Map 查找 + 行 update。
  assert.ok(average < first, `缓存后应快于首次（首次 ${first.toFixed(1)}ms，均值 ${average.toFixed(1)}ms）`)
  assert.ok(average < 100, `100k 构件选择切换均值应 <100ms，实际 ${average.toFixed(1)}ms`)
})

/* ── 底栏表格 ─────────────────────────────────────────────── */

function mountTables(api) {
  const store = createWorkbenchStore()
  store.setDocument(sampleDocument())
  if (api !== undefined) store.setApi(api)
  const document = createStubDocument()
  const container = document.createElement('div')
  const unmount = createTablesPanel(store).mount(container, { workspaceId: null, flash() {} })
  return { store, container, unmount }
}

test('底栏（原语路径）：标签是 Button，点击切换 dataset.tab；结果空态用 Card', () => {
  const fakeUi = createFakeUi()
  const api = createTestApi(fakeUi)
  const { container, unmount } = mountTables(api)

  // 根节点自己也带 data-tab（当前标签），标签按钮按 tagName 过滤。
  const tabs = collectElements(
    container,
    (element) => element.dataset?.tab !== undefined && element.tagName === 'BUTTON',
  )
  assert.equal(tabs.length, 3, '三个标签')
  for (const tab of tabs) assert.equal(tab.tagName, 'BUTTON', '标签应是原语 Button')
  // 为兼容既有自动化/测试选择器，标签同时保留 `bio-table-tab` 类；
  // 这里按 tagName 区分原语 Button 与旧 div 标签。
  assert.equal(collectElements(container, (element) =>
    typeof element.className === 'string' &&
    element.className.split(/\s+/).includes('bio-table-tab') &&
    element.tagName === 'DIV',
  ).length, 0, '原语路径不应再渲染旧的 div 标签')

  tabs.find((element) => element.dataset.tab === 'results').dispatch('click')
  const root = collectElements(container, (element) =>
    typeof element.className === 'string' && element.className.includes('bio-bottom-tables'),
  )[0]
  assert.equal(root.dataset.tab, 'results')
  assert.match(container.textContent, /尚未求解/)
  assert.ok(fakeUi.calls.includes('Card'), '结果空态应使用 Card')
  unmount()
})

test('底栏（无 api.ui）：退回旧的 div 标签（兼容旧宿主）', () => {
  const fakeUi = createFakeUi()
  const { container, unmount } = mountTables(undefined)
  assert.equal(fakeUi.calls.length, 0)
  const legacyTabs = collectElements(container, (element) =>
    typeof element.className === 'string' &&
    element.className.split(/\s+/).includes('bio-table-tab'),
  )
  assert.equal(legacyTabs.length, 3)
  assert.equal(
    collectElements(container, (element) => element.dataset?.tab !== undefined && element.tagName === 'BUTTON')
      .length,
    0,
  )
  unmount()
})
