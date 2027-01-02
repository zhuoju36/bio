/**
 * 模型 / 思考强度专用 popover 的 DOM 测试。
 *
 * 覆盖 DSH 对齐的关键交互：根菜单 → 模型/强度下钻、保存成功才更新标签并
 * 关闭、失败保留菜单和旧值、目录错误可重试、搜索（>4 个模型）、键盘关闭
 * 与焦点归还。
 */
import assert from 'node:assert/strict'
import { test } from 'node:test'

import { createModelSelector } from '../model-selector.js'
import { click, createStubDocument, findByClass, flush } from './dom-stub.js'

const CATALOG = {
  ok: true,
  provider: 'deepseek',
  providerLabel: 'DeepSeek',
  model: 'deepseek-flash',
  models: [
    {
      id: 'deepseek-flash',
      name: 'DeepSeek Flash',
      contextWindow: 1000000,
      reasoningEfforts: ['high', 'max'],
      defaultReasoningEffort: 'high',
    },
    {
      id: 'deepseek-v4-pro',
      name: 'DeepSeek V4 Pro',
      contextWindow: 2000000,
      reasoningEfforts: ['high', 'max'],
      defaultReasoningEffort: 'high',
    },
    { id: 'plain-model' },
  ],
}

const STATUS = {
  configured: true,
  provider: 'deepseek',
  providerLabel: 'DeepSeek',
  model: 'deepseek-flash',
  reasoningEffort: '',
  contextWindow: 1000000,
}

function jsonResponse(body, status = 200) {
  return {
    ok: status >= 200 && status < 300,
    status,
    async json() {
      return body
    },
  }
}

function mountSelector(options = {}) {
  const doc = createStubDocument()
  const container = doc.createElement('div')
  doc.body.append(container)
  const calls = []
  const selectors = []
  const fetch =
    options.fetch ??
    (async (url) => {
      calls.push(String(url))
      return jsonResponse(options.catalog ?? CATALOG)
    })
  const saves = []
  const selector = createModelSelector({
    doc,
    container,
    fetch,
    saveSelection:
      options.saveSelection ??
      (async (selection) => {
        saves.push(selection)
        const next =
          selection === null
            ? null
            : {
                provider: selection.provider,
                model: selection.model,
                ...(selection.reasoningEffort === undefined
                  ? {}
                  : { reasoningEffort: selection.reasoningEffort }),
              }
        return {
          ok: true,
          session: { id: 's-model-0001', ...(next === null ? { modelSelection: null } : { modelSelection: next }) },
        }
      }),
    ...options.selector,
  })
  selectors.push(selector)
  return { doc, container, selector, calls, saves }
}

const optionByText = (nodes, text) =>
  nodes.find((node) => node.textContent.includes(text))

test('选择器：目录加载后按钮显示 服务商 · 模型 · 默认强度，点击打开根菜单', async () => {
  const { doc, selector, calls } = mountSelector()
  try {
    selector.setStatus(STATUS)
    await flush()
    assert.equal(calls.filter((url) => url === '/api/ai/models').length, 1)
    const trigger = selector.trigger
    assert.equal(trigger.textContent, 'DeepSeek · DeepSeek Flash · high')
    assert.equal(trigger.disabled, false)

    click(trigger)
    assert.equal(selector.isOpen, true)
    assert.equal(trigger.getAttribute('aria-expanded'), 'true')
    const cells = findByClass(selector.popover, 'bio-ai-model-cell')
    assert.equal(cells.length, 2, '根菜单只有模型 / 思考强度两行')
    assert.match(cells[0].textContent, /模型.*DeepSeek Flash/u)
    assert.match(cells[1].textContent, /思考强度.*high/u)
    assert.equal(findByClass(selector.popover, 'bio-ai-model-search').length, 0, '3 个模型不显示搜索')
    assert.equal(doc.activeElement, cells[0], '打开后焦点落在第一行')
  } finally {
    selector.destroy()
  }
})

test('选择器：选模型发送完整选择、成功后更新标签并关闭；再改强度只换 effort', async () => {
  const { doc, selector, saves } = mountSelector()
  try {
    selector.setStatus(STATUS)
    await flush()
    click(selector.trigger)
    click(findByClass(selector.popover, 'bio-ai-model-cell')[0])
    const options = findByClass(selector.popover, 'bio-ai-model-option')
    assert.equal(options.length, 3)
    assert.equal(
      options.find((option) => option.getAttribute('aria-checked') === 'true').textContent,
      'DeepSeek Flash✓',
    )
    click(optionByText(options, 'DeepSeek V4 Pro'))
    await flush()
    assert.deepEqual(saves[0], { provider: 'deepseek', model: 'deepseek-v4-pro' })
    assert.equal(selector.isOpen, false)
    assert.equal(selector.trigger.textContent, 'DeepSeek · DeepSeek V4 Pro · high')
    assert.equal(selector.trigger.getAttribute('aria-expanded'), 'false')

    click(selector.trigger)
    click(findByClass(selector.popover, 'bio-ai-model-cell')[1])
    const efforts = findByClass(selector.popover, 'bio-ai-model-option')
    assert.deepEqual(
      efforts.map((option) => option.textContent),
      ['high✓', 'max'],
    )
    click(optionByText(efforts, 'max'))
    await flush()
    assert.deepEqual(saves[1], {
      provider: 'deepseek',
      model: 'deepseek-v4-pro',
      reasoningEffort: 'max',
    })
    assert.equal(selector.trigger.textContent, 'DeepSeek · DeepSeek V4 Pro · max')
  } finally {
    selector.destroy()
  }
})

test('选择器：保存失败保留菜单、错误和旧标签，下一次点击成功才更新', async () => {
  let fail = true
  const { selector, saves } = mountSelector({
    async saveSelection(selection) {
      saves.push(selection)
      if (fail) return { ok: false, error: '服务端拒绝了这次选择' }
      return {
        ok: true,
        session: {
          id: 's-model-0001',
          modelSelection: { provider: 'deepseek', model: 'deepseek-v4-pro' },
        },
      }
    },
  })
  try {
    selector.setStatus(STATUS)
    await flush()
    click(selector.trigger)
    click(findByClass(selector.popover, 'bio-ai-model-cell')[0])
    click(optionByText(findByClass(selector.popover, 'bio-ai-model-option'), 'DeepSeek V4 Pro'))
    await flush()
    assert.equal(selector.isOpen, true, '失败不关闭菜单')
    assert.equal(selector.trigger.textContent, 'DeepSeek · DeepSeek Flash · high', '不提前更新标签')
    assert.match(
      findByClass(selector.popover, 'bio-ai-model-error')[0].textContent,
      /保存失败：服务端拒绝了这次选择/u,
    )

    fail = false
    click(optionByText(findByClass(selector.popover, 'bio-ai-model-option'), 'DeepSeek V4 Pro'))
    await flush()
    assert.equal(saves.length, 2)
    assert.equal(selector.isOpen, false)
    assert.equal(selector.trigger.textContent, 'DeepSeek · DeepSeek V4 Pro · high')
  } finally {
    selector.destroy()
  }
})

test('选择器：目录失败显示可操作错误和重试；重试成功后模型列表出现', async () => {
  let calls = 0
  const { selector } = mountSelector({
    fetch: async (url) => {
      calls += 1
      if (calls === 1) return jsonResponse({ ok: false, error: '服务商目录暂时不可用' }, 502)
      return jsonResponse(CATALOG)
    },
  })
  try {
    selector.setStatus(STATUS)
    await flush()
    assert.equal(selector.trigger.textContent, 'DeepSeek · deepseek-flash', '目录失败时回退显示服务配置的模型')
    click(selector.trigger)
    assert.match(
      findByClass(selector.popover, 'bio-ai-model-error')[0].textContent,
      /模型目录加载失败：服务商目录暂时不可用/u,
    )
    click(findByClass(selector.popover, 'bio-ai-model-retry')[0])
    await flush()
    assert.equal(calls, 2, '重试必须重新发目录请求')
    click(findByClass(selector.popover, 'bio-ai-model-cell')[0])
    assert.equal(findByClass(selector.popover, 'bio-ai-model-option').length, 3)
  } finally {
    selector.destroy()
  }
})

test('选择器：超过 4 个模型显示搜索，输入过滤后 Enter 选择高亮项', async () => {
  const many = {
    ...CATALOG,
    models: [
      ...CATALOG.models,
      { id: 'extra-one', name: 'Extra One' },
      { id: 'extra-two', name: 'Extra Two' },
      { id: 'mock-mini', name: 'Mock Mini' },
      { id: 'mock-vision', name: 'Mock Vision' },
    ],
  }
  const { selector, saves } = mountSelector({ catalog: many })
  try {
    selector.setStatus(STATUS)
    await flush()
    click(selector.trigger)
    click(findByClass(selector.popover, 'bio-ai-model-cell')[0])
    const search = findByClass(selector.popover, 'bio-ai-model-search')[0]
    assert.ok(search, '5 个模型必须出现搜索框')
    search.value = 'mini'
    search.dispatch('input')
    const miniMatches = findByClass(selector.popover, 'bio-ai-model-option')
    assert.deepEqual(
      miniMatches.map((option) => option.textContent),
      ['Mock Mini'],
      '模型名与 id 分开匹配，不能跨字段拼出假命中',
    )
    const searchAgain = findByClass(selector.popover, 'bio-ai-model-search')[0]
    searchAgain.value = 'two'
    searchAgain.dispatch('input')
    const visible = findByClass(selector.popover, 'bio-ai-model-option')
    assert.equal(visible.length, 1)
    assert.equal(visible[0].textContent, 'Extra Two')
    selector.popover.dispatch('keydown', { key: 'Enter', target: findByClass(selector.popover, 'bio-ai-model-search')[0] })
    await flush()
    assert.deepEqual(saves[0], { provider: 'deepseek', model: 'extra-two' })
    assert.equal(selector.isOpen, false)
  } finally {
    selector.destroy()
  }
})

test('选择器：Esc 从下钻页回根菜单，再 Esc 关闭并把焦点还给触发按钮', async () => {
  const { doc, selector } = mountSelector()
  try {
    selector.setStatus(STATUS)
    await flush()
    click(selector.trigger)
    click(findByClass(selector.popover, 'bio-ai-model-cell')[0])
    assert.equal(selector.isOpen, true)
    selector.popover.dispatch('keydown', {
      key: 'Escape',
      target: doc.activeElement ?? selector.popover,
    })
    assert.equal(selector.isOpen, true, '第一次 Esc 只回根菜单')
    assert.ok(findByClass(selector.popover, 'bio-ai-model-cell').length > 0)
    selector.popover.dispatch('keydown', {
      key: 'Escape',
      target: doc.activeElement ?? selector.popover,
    })
    assert.equal(selector.isOpen, false)
    assert.equal(doc.activeElement, selector.trigger)
  } finally {
    selector.destroy()
  }
})

test('选择器：清掉会话覆盖后回到设置默认；未配置时按钮禁用', async () => {
  const { selector, saves } = mountSelector()
  try {
    selector.setStatus(STATUS)
    await flush()
    selector.setSession({
      id: 's-model-0001',
      modelSelection: { provider: 'deepseek', model: 'deepseek-v4-pro', reasoningEffort: 'max' },
    })
    assert.equal(selector.trigger.textContent, 'DeepSeek · DeepSeek V4 Pro · max')
    click(selector.trigger)
    const reset = findByClass(selector.popover, 'bio-ai-model-cell')[2]
    assert.match(reset.textContent, /跟随设置默认/u)
    click(reset)
    await flush()
    assert.equal(saves[0], null)
    assert.equal(selector.trigger.textContent, 'DeepSeek · DeepSeek Flash · high')
    assert.match(selector.popover.className, /is-hidden/u, '保存成功后关闭浮层')

    selector.setStatus({ configured: false, provider: 'deepseek', model: 'deepseek-flash' })
    assert.equal(selector.trigger.disabled, true)
    assert.match(selector.trigger.textContent, /未配置 API Key/u)
  } finally {
    selector.destroy()
  }
})

test('选择器：下钻重绘后旧按钮脱离文档，冒泡的 document 点击不能误关菜单', async () => {
  const { doc, selector } = mountSelector()
  try {
    selector.setStatus(STATUS)
    await flush()
    click(selector.trigger)
    const oldCell = findByClass(selector.popover, 'bio-ai-model-cell')[0]
    click(oldCell)
    assert.equal(selector.isOpen, true, '点击模型行应进入模型列表')
    assert.ok(findByClass(selector.popover, 'bio-ai-model-option').length > 0)

    // 真浏览器里这次 click 会冒泡到 document；composedPath 在派发时已经
    // 记录了 panel 祖先，不能因为 target 已被 replaceChildren 摘除而误判外部点击。
    doc.dispatch('click', {
      target: oldCell,
      composedPath: () => [oldCell, selector.popover, doc],
    })
    assert.equal(selector.isOpen, true)
    assert.ok(findByClass(selector.popover, 'bio-ai-model-option').length > 0)
  } finally {
    selector.destroy()
  }
})

test('选择器：选择模型后目录里的 contextWindow 通过 onEffectiveChange 上报', async () => {
  const infos = []
  const { selector } = mountSelector({
    selector: undefined,
  })
  try {
    // 重新建一个带回调的实例，避免共用默认 fixture 的闭包。
    const doc = createStubDocument()
    const container = doc.createElement('div')
    doc.body.append(container)
    const second = createModelSelector({
      doc,
      container,
      fetch: async () => jsonResponse(CATALOG),
      saveSelection: async (selection) => ({
        ok: true,
        session: {
          id: 's-model-0001',
          modelSelection:
            selection === null
              ? null
              : { provider: selection.provider, model: selection.model },
        },
      }),
      onEffectiveChange: (info) => infos.push(info),
    })
    second.setStatus(STATUS)
    await flush()
    assert.equal(infos.at(-1).contextWindow, 1000000)
    click(second.trigger)
    click(findByClass(second.popover, 'bio-ai-model-cell')[0])
    click(optionByText(findByClass(second.popover, 'bio-ai-model-option'), 'DeepSeek V4 Pro'))
    await flush()
    assert.equal(infos.at(-1).contextWindow, 2000000)
    second.destroy()
  } finally {
    selector.destroy()
  }
})

test('选择器（B3-M5）：refreshCatalog 在首次目录加载未完成时也能覆盖旧请求', async () => {
  let resolveFirst
  let resolveSecond
  let callCount = 0
  const urls = []
  const { selector } = mountSelector({
    fetch: (url) => {
      callCount += 1
      urls.push(String(url))
      if (callCount === 1) {
        return new Promise((resolve) => {
          resolveFirst = resolve
        })
      }
      return new Promise((resolve) => {
        resolveSecond = resolve
      })
    },
  })
  try {
    selector.setStatus(STATUS)
    assert.equal(callCount, 1)
    assert.equal(urls[0], '/api/ai/models')

    // 首次目录还在加载中，设置更新触发 refreshCatalog()：必须发出 refresh=1 请求并作废旧请求。
    selector.refreshCatalog()
    assert.equal(callCount, 2, 'refresh=true 不能被在途的普通加载拦下')
    assert.equal(urls[1], '/api/ai/models?refresh=1')

    resolveSecond(
      jsonResponse({
        ...CATALOG,
        models: [{ id: 'deepseek-fresh', name: 'DeepSeek Fresh' }],
      }),
    )
    await flush()
    resolveFirst(jsonResponse(CATALOG))
    await flush()

    click(selector.trigger)
    click(findByClass(selector.popover, 'bio-ai-model-cell')[0])
    const options = findByClass(selector.popover, 'bio-ai-model-option')
    assert.deepEqual(
      options.map((node) => node.textContent),
      ['DeepSeek Fresh'],
      '晚到的旧目录响应不得覆盖 refreshCatalog 的结果',
    )
  } finally {
    selector.destroy()
  }
})

test('选择器（B3-M5）：保存模型期间切换会话时取消旧保存、复位 pending 并允许新会话选择', async () => {
  let resolveFirstSave
  let saveCalls = 0
  const { selector } = mountSelector({
    saveSelection: (selection) => {
      saveCalls += 1
      if (saveCalls === 1) {
        return new Promise((resolve) => {
          resolveFirstSave = resolve
        })
      }
      return Promise.resolve({
        ok: true,
        session: {
          id: 's-session-2',
          modelSelection: selection,
        },
      })
    },
  })
  try {
    selector.setStatus(STATUS)
    await flush()
    selector.setSession({ id: 's-session-1', modelSelection: null })
    click(selector.trigger)
    click(findByClass(selector.popover, 'bio-ai-model-cell')[0])
    click(optionByText(findByClass(selector.popover, 'bio-ai-model-option'), 'DeepSeek V4 Pro'))
    assert.equal(selector.trigger.getAttribute('aria-busy'), 'true')

    // 保存未返回前切到新会话：pending 立即复位，旧保存晚到后被丢弃。
    selector.setSession({ id: 's-session-2', modelSelection: null })
    assert.equal(selector.trigger.getAttribute('aria-busy'), 'false')
    assert.equal(selector.isOpen, false)

    resolveFirstSave({
      ok: true,
      session: {
        id: 's-session-1',
        modelSelection: { provider: 'deepseek', model: 'deepseek-v4-pro' },
      },
    })
    await flush()
    assert.equal(
      selector.trigger.textContent,
      'DeepSeek · DeepSeek Flash · high',
      '旧会话晚到的保存结果不得污染新会话标签',
    )

    // 新会话仍可正常打开并保存。
    click(selector.trigger)
    assert.equal(selector.isOpen, true)
    click(findByClass(selector.popover, 'bio-ai-model-cell')[0])
    click(optionByText(findByClass(selector.popover, 'bio-ai-model-option'), 'DeepSeek V4 Pro'))
    await flush()
    assert.equal(saveCalls, 2)
    assert.equal(selector.trigger.textContent, 'DeepSeek · DeepSeek V4 Pro · high')
  } finally {
    selector.destroy()
  }
})

test('选择器（B3-L7）：搜索输入保持节点挂载且使用 role=combobox，无匹配时移除 aria-activedescendant', async () => {
  const many = {
    ...CATALOG,
    models: [
      ...CATALOG.models,
      { id: 'extra-one', name: 'Extra One' },
      { id: 'extra-two', name: 'Extra Two' },
    ],
  }
  const { selector } = mountSelector({ catalog: many })
  try {
    selector.setStatus(STATUS)
    await flush()
    click(selector.trigger)
    click(findByClass(selector.popover, 'bio-ai-model-cell')[0])
    const search = findByClass(selector.popover, 'bio-ai-model-search')[0]
    assert.equal(search.getAttribute('role'), 'combobox')
    assert.ok(search.getAttribute('aria-activedescendant'))

    // 输入过滤与键盘上下移动时，必须复用同一个 <input> 节点（保护 IME 组合与光标）。
    search.value = 'extra'
    search.dispatch('input')
    assert.equal(findByClass(selector.popover, 'bio-ai-model-search')[0], search)
    const firstActive = search.getAttribute('aria-activedescendant')
    selector.popover.dispatch('keydown', { key: 'ArrowDown', target: search })
    assert.equal(findByClass(selector.popover, 'bio-ai-model-search')[0], search)
    assert.notEqual(search.getAttribute('aria-activedescendant'), firstActive)

    // 无匹配时移除 aria-activedescendant（而不是写入空串）。
    search.value = 'definitely-no-match-xyz'
    search.dispatch('input')
    assert.equal(findByClass(selector.popover, 'bio-ai-model-search')[0], search)
    assert.equal(search.getAttribute('aria-activedescendant'), undefined)
    assert.equal('aria-activedescendant' in search.attributes, false)
  } finally {
    selector.destroy()
  }
})

test('选择器（B3-L7）：从思考强度子页按 Esc / Shift+Tab 返回时焦点回到思考强度行', async () => {
  const { doc, selector } = mountSelector()
  try {
    selector.setStatus(STATUS)
    await flush()
    click(selector.trigger)
    click(findByClass(selector.popover, 'bio-ai-model-cell')[1])
    assert.equal(findByClass(selector.popover, 'bio-ai-model-option').length, 2)

    selector.popover.dispatch('keydown', {
      key: 'Escape',
      target: doc.activeElement ?? selector.popover,
    })
    let cells = findByClass(selector.popover, 'bio-ai-model-cell')
    assert.equal(doc.activeElement, cells[1], 'Esc 从思考强度返回时焦点应回到思考强度行')

    // Shift+Tab 同样返回到思考强度行。
    click(cells[1])
    selector.popover.dispatch('keydown', {
      key: 'Tab',
      shiftKey: true,
      target: doc.activeElement ?? selector.popover,
    })
    cells = findByClass(selector.popover, 'bio-ai-model-cell')
    assert.equal(doc.activeElement, cells[1], 'Shift+Tab 从思考强度返回时焦点应回到思考强度行')
  } finally {
    selector.destroy()
  }
})
