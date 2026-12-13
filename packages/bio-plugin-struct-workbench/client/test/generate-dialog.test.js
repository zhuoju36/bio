/**
 * 轴网生成对话框的测试（最小 DOM 替身）。
 *
 * 锁的是用户能看见的决策点：
 *
 *  - 打开就预演（服务端算公式），参数变化防抖后只发一次；
 *  - 参数非法 → 输入框标红 + 一行中文提示 + 「生成」禁用，且**不**请求预演；
 *  - 生成成功 → 关闭窗口 + 状态栏统计 + 生成请求带的是转换后的参数
 *    （kN/m² → N/m²、数值数组而不是输入框字符串）；
 *  - 生成失败 → **不关闭**，底部显示服务端中文原因；
 *  - 参数改过未生成 → 关闭前问一句；生成成功后不再问；
 *  - 功能区命令注册：同 id 的骨架占位还在时会抛错，插件必须继续装配并显式提示。
 */

import assert from 'node:assert/strict'
import { test } from 'node:test'

import { openGenerateDialog } from '../generate-dialog.js'
import { translate } from '../i18n.js'
import plugin from '../index.js'
import { collectElements, createStubDocument, findByClass, findByTag } from './dom-stub.js'
import { sampleDocument } from './fixtures.js'

/* ─────────────────────────── 夹具 ─────────────────────────── */

/** 与服务端 `FrameGenerationPreview` 同形。 */
function samplePreview() {
  return {
    nodes: 48,
    members: 87,
    supports: 12,
    slabs: 0,
    stories: 3,
    axisX: [0, 6, 12, 18],
    axisY: [0, 5, 10],
    elevations: [0, 3.6, 7.2, 10.8],
    creates: ['C30', '柱 400×400', '梁 300×600'],
  }
}

function sampleReport() {
  return { nodes: 48, members: 87, supports: 12, slabs: 0, stories: 3, notes: [] }
}

/**
 * 平台 `openDialog` 的替身：同样遵守 onBeforeClose / onClose 契约。
 *
 * 不复用 `bio-ui` 的真实实现，是因为客户端插件**不 import bio-ui**；
 * 对话框只依赖 facade 的 `api.openDialog`，替身正好锁住这条契约。
 */
function createDialogHost(doc) {
  const opened = []
  function openDialog(options) {
    const root = doc.createElement('div')
    const body = doc.createElement('div')
    const footer = doc.createElement('footer')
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
    opened.push({ options, handle, root, body, footer, isClosed: () => closed })
    return handle
  }
  return { openDialog, opened, last: () => opened[opened.length - 1] }
}

/** 带生成能力的假数据源；`overrides.preview/generate` 可换失败路径。 */
function createGenerationSource(overrides = {}) {
  const calls = { preview: [], generate: [] }
  const source = {
    previewGeneration: async (options) => {
      calls.preview.push(options)
      return typeof overrides.preview === 'function'
        ? overrides.preview(options)
        : { ok: true, preview: samplePreview() }
    },
    generate: async (options) => {
      calls.generate.push(options)
      return typeof overrides.generate === 'function'
        ? overrides.generate(options)
        : { ok: true, report: sampleReport(), analysisBlocked: false }
    },
    document: () => sampleDocument(),
    reload: async () => {},
  }
  return { source, calls }
}

/** 组装 facade 替身；`source` 默认放 `api.structWorkbench`（生产路径）。 */
function makeApi(doc, source, extra = {}) {
  const host = createDialogHost(doc)
  const statuses = []
  const shellStatuses = []
  const notifications = []
  const api = {
    shell: {
      setStatus(text) {
        shellStatuses.push(text)
      },
    },
    openDialog: host.openDialog,
    setStatus(text) {
      statuses.push(text)
    },
    notify(message, kind) {
      notifications.push({ message, kind })
    },
    structWorkbench: source,
    ...extra,
  }
  return { api, host, statuses, shellStatuses, notifications }
}

/** 等微任务 / 一个定时器轮次跑完。 */
function flush(milliseconds = 0) {
  return new Promise((resolve) => setTimeout(resolve, milliseconds))
}

/** 找对话框里唯一一个 class 命中的元素。 */
function byClass(root, className) {
  const found = findByClass(root, className)
  assert.equal(found.length, 1, `期望恰好一个 .${className}，实际 ${found.length}`)
  return found[0]
}

/* ─────────────────────────── 用例 ─────────────────────────── */

test('打开即预演：参数默认 X 3 跨 6 m / Y 2 跨 5 m / 3 层，且请求只有一次', async () => {
  const doc = createStubDocument()
  const { source, calls } = createGenerationSource()
  const { api, host } = makeApi(doc, source)

  const handle = openGenerateDialog(api, { source, debounceMs: 20 })
  assert.equal(host.opened.length, 1)
  assert.equal(host.opened[0].options.title, translate('zh-CN', 'workbench.generate.title'))
  // P155：尺寸改为档位（wide=720×600）。
  assert.equal(host.opened[0].options.size, 'wide')
  assert.equal(host.opened[0].options.width, undefined)

  // 防抖期间不发请求。
  assert.equal(calls.preview.length, 0)
  await flush(40)
  assert.equal(calls.preview.length, 1)

  const options = calls.preview[0]
  assert.deepEqual(options.axisX.spans, [6, 6, 6])
  assert.deepEqual(options.axisY.spans, [5, 5])
  assert.deepEqual(options.stories.heights, [3.6, 3.6, 3.6])
  assert.equal(options.stories.baseElevation, 0)
  assert.deepEqual(options.want, { columns: true, beams: true, slabs: false, supports: true })
  // 未勾楼板：即使勾着"施加恒载"也不传 load（生成器不会写面荷载）。
  assert.equal('load' in options, false)

  // 统计行来自服务端预演，不是前端自己算的。
  assert.match(handle.body.textContent, /将生成：48 节点 \/ 87 构件/)
  assert.match(handle.body.textContent, /将新建：C30、柱 400×400、梁 300×600/)
  handle.close()
})

test('参数变更防抖：防抖窗口内连续改两次只发一次预演', async () => {
  const doc = createStubDocument()
  const { source, calls } = createGenerationSource()
  const { api, host } = makeApi(doc, source)
  const handle = openGenerateDialog(api, { source, debounceMs: 30 })
  await flush(50)
  assert.equal(calls.preview.length, 1)

  const spans = findByClass(host.last().body, 'gen-span-input')
  spans[0].value = '7'
  spans[0].dispatch('input')
  spans[0].value = '8'
  spans[0].dispatch('input')
  await flush(80)

  assert.equal(calls.preview.length, 2, '两次输入应折叠成一次预演')
  assert.equal(calls.preview[1].axisX.spans[0], 8)
  handle.close()
})

test('预演竞态：旧参数的响应晚到，不覆盖新参数的统计', async () => {
  const doc = createStubDocument()
  const resolvers = []
  const source = {
    previewGeneration: () =>
      new Promise((resolve) => {
        resolvers.push(resolve)
      }),
    generate: async () => ({ ok: true, report: sampleReport(), analysisBlocked: false }),
    document: () => sampleDocument(),
    reload: async () => {},
  }
  const { api, host } = makeApi(doc, source)
  const handle = openGenerateDialog(api, { source, debounceMs: 1 })
  await flush(5)
  assert.equal(resolvers.length, 1, '打开后第一个预演开始')

  const span = findByClass(host.last().body, 'gen-span-input')[0]
  span.value = '7'
  span.dispatch('input')
  await flush(5)
  assert.equal(resolvers.length, 2, '参数变化触发第二次预演')

  // 旧请求先返回：它的 11 不能出现在界面上（那是旧参数的结果）。
  resolvers[0]({ ok: true, preview: { ...samplePreview(), nodes: 11 } })
  await flush(5)
  const counts = byClass(host.last().body, 'gen-summary-counts')
  assert.doesNotMatch(counts.textContent, /11 节点/)

  // 新请求返回后才更新。
  resolvers[1]({ ok: true, preview: { ...samplePreview(), nodes: 22 } })
  await flush(5)
  assert.match(counts.textContent, /22 节点/)
  handle.close()
})

test('参数非法：跨度 0 → 输入框标红、中文提示、生成按钮禁用、不发预演', async () => {
  const doc = createStubDocument()
  const { source, calls } = createGenerationSource()
  const { api, host } = makeApi(doc, source)
  const handle = openGenerateDialog(api, { source, debounceMs: 1 })
  await flush(5)

  const span = findByClass(host.last().body, 'gen-span-input')[0]
  span.value = '0'
  span.dispatch('input')
  await flush(5)

  const hint = byClass(host.last().body, 'gen-client-hint')
  assert.match(hint.textContent, /X 向第 1 跨跨度必须为正（米）/)
  assert.match(span.className, /is-invalid/)
  const generate = byClass(host.last().footer, 'gen-generate')
  assert.equal(generate.disabled, true)
  // 本地已非法：不该再打服务端（请求次数停在打开时那一次）。
  assert.equal(calls.preview.length, 1)
  handle.close()
})

test('跨数变化：动态增删跨度输入框，新跨默认 6 m / 5 m，标签带"第 N 跨"', async () => {
  const doc = createStubDocument()
  const { source } = createGenerationSource()
  const { api, host } = makeApi(doc, source)
  const handle = openGenerateDialog(api, { source, debounceMs: 1000 })
  const body = host.last().body

  assert.equal(findByClass(body, 'gen-span-input').length, 5)

  const countX = findByClass(body, 'gen-count')[0]
  countX.value = '4'
  countX.dispatch('input')
  assert.equal(findByClass(body, 'gen-span-input').length, 6)
  assert.match(body.textContent, /第 4 跨/)
  assert.equal(findByClass(body, 'gen-span-input')[3].value, '6')

  const countY = findByClass(body, 'gen-count')[1]
  countY.value = '1'
  countY.dispatch('input')
  assert.equal(findByClass(body, 'gen-span-input').length, 5)
  assert.equal(findByClass(body, 'gen-span-input')[4].value, '5')
  handle.close()
})

test('生成成功：关闭窗口、状态栏统计、请求参数已从工程单位换成 SI', async () => {
  const doc = createStubDocument()
  const { source, calls } = createGenerationSource()
  const { api, host, statuses, shellStatuses } = makeApi(doc, source)
  const handle = openGenerateDialog(api, { source, debounceMs: 1 })
  await flush(5)

  const generate = byClass(host.last().footer, 'gen-generate')
  assert.equal(generate.disabled, false)
  generate.dispatch('click')
  await flush(5)

  assert.equal(calls.generate.length, 1)
  assert.equal(calls.generate[0].load, undefined)
  assert.equal(host.last().isClosed(), true)
  const expected = '已生成 48 节点 / 87 构件（Ctrl+Z 撤销）'
  assert.deepEqual(statuses, [expected])
  // 宿主的 api.setStatus 会被工作台状态覆盖，所以还要直接写外壳状态栏。
  assert.deepEqual(shellStatuses, [expected])
})

test('生成成功：勾楼板 + 恒载 2.0 kN/m² 时，请求里是 2000 N/m²（SI）', async () => {
  const doc = createStubDocument()
  const { source, calls } = createGenerationSource()
  const { api, host } = makeApi(doc, source)
  const handle = openGenerateDialog(api, { source, debounceMs: 1 })

  // 四个复选框顺序：柱 / 梁 / 楼板 / 柱脚固定。
  const checks = findByClass(host.last().body, 'gen-check-input')
  const slabCheck = checks[2]
  assert.equal(slabCheck.checked, false)
  slabCheck.checked = true
  slabCheck.dispatch('change')
  await flush(10)

  const generate = byClass(host.last().footer, 'gen-generate')
  generate.dispatch('click')
  await flush(5)

  assert.equal(calls.generate.length, 1)
  assert.deepEqual(calls.generate[0].want, {
    columns: true,
    beams: true,
    slabs: true,
    supports: true,
  })
  assert.equal(calls.generate[0].load.floorDead, 2000)
  handle.close()
})

test('生成失败：窗口不关，底部显示服务端中文原因，按钮恢复可点', async () => {
  const doc = createStubDocument()
  const { source, calls } = createGenerationSource({
    generate: () => ({
      ok: false,
      error: {
        code: 'generation-failed',
        message: '第 2 层高必须为正，当前 0（单位：米）；零 / 负 / NaN 层高会让柱子长度为零。',
        field: 'stories.heights[1]',
      },
    }),
  })
  const { api, host } = makeApi(doc, source)
  const handle = openGenerateDialog(api, { source, debounceMs: 1 })
  await flush(5)

  byClass(host.last().footer, 'gen-generate').dispatch('click')
  await flush(5)

  assert.equal(host.last().isClosed(), false, '生成失败必须保持窗口打开')
  assert.match(host.last().footer.textContent, /第 2 层高必须为正/)
  assert.equal(byClass(host.last().footer, 'gen-generate').disabled, false)
  assert.equal(calls.generate.length, 1)
  handle.close()
})

test('关闭守卫：参数改过未生成要确认；未改过 / 生成成功后直接关', async () => {
  const doc = createStubDocument()

  // ① 没改过参数：不打扰用户。
  {
    const { source } = createGenerationSource()
    const { api, host } = makeApi(doc, source)
    const confirmed = []
    const handle = openGenerateDialog(api, {
      source,
      debounceMs: 1000,
      confirm: (message) => {
        confirmed.push(message)
        return true
      },
    })
    handle.close()
    assert.deepEqual(confirmed, [])
    assert.equal(host.last().isClosed(), true)
  }

  // ② 改过参数：问一句；答"取消"则不关，答"确定"才关。
  {
    const { source } = createGenerationSource()
    const { api, host } = makeApi(doc, source)
    const answers = [false, true]
    const messages = []
    const handle = openGenerateDialog(api, {
      source,
      debounceMs: 1000,
      confirm: (message) => {
        messages.push(message)
        return answers.shift()
      },
    })
    const span = findByClass(host.last().body, 'gen-span-input')[0]
    span.value = '7'
    span.dispatch('input')

    handle.close()
    assert.equal(host.last().isClosed(), false)
    assert.deepEqual(messages, ['参数未应用，确定关闭？'])

    handle.close()
    assert.equal(host.last().isClosed(), true)
    assert.deepEqual(messages, ['参数未应用，确定关闭？', '参数未应用，确定关闭？'])
  }

  // ③ 生成成功后关闭：不再确认。
  {
    const { source } = createGenerationSource()
    const { api, host } = makeApi(doc, source)
    const confirmed = []
    const handle = openGenerateDialog(api, {
      source,
      debounceMs: 1,
      confirm: (message) => {
        confirmed.push(message)
        return false
      },
    })
    await flush(5)
    byClass(host.last().footer, 'gen-generate').dispatch('click')
    await flush(5)
    assert.equal(host.last().isClosed(), true)
    assert.deepEqual(confirmed, [])
  }
})

test('功能区：apply 注册 struct.model.grid（同 id 占位仍在时显式提示且插件继续装配）', () => {
  const doc = createStubDocument()
  const { source } = createGenerationSource()
  const commands = []
  const notifications = []
  const host = createDialogHost(doc)
  const api = {
    registerPanel: () => () => {},
    setStatus: () => {},
    notify: (message, kind) => notifications.push({ message, kind }),
    structWorkbench: source,
    registerRibbonCommand(command) {
      commands.push(command)
      return () => {}
    },
    openDialog: host.openDialog,
  }

  const dispose = plugin.apply(api)
  assert.equal(typeof dispose, 'function')
  // 插件现在注册多条命令（轴网生成 + 材料/截面定义），这里只钉轴网生成这一条。
  const grid = commands.find((command) => command.id === 'struct.model.grid')
  assert.ok(grid !== undefined, '应注册 struct.model.grid')
  assert.equal(grid.title(), translate('zh-CN', 'workbench.model.grid'))
  assert.equal(grid.tab, 'define')
  assert.equal(grid.group, 'generate')
  assert.equal(grid.groupLabel(), translate('zh-CN', 'workbench.group.generate'))
  assert.equal(grid.size, 'large')

  // 点击命令 → 打开对话框（命令里的 source 就是 api.structWorkbench）。
  grid.run()
  assert.equal(host.opened.length, 1)
  assert.equal(host.opened[0].options.title, translate('zh-CN', 'workbench.generate.title'))
  host.last().handle.close()
  dispose()

  // ② 重复 id（骨架占位还没删）：不能抛，必须显式提示，其余装配照常。
  const duplicateApi = {
    ...api,
    registerRibbonCommand() {
      throw new Error('功能区命令 id 重复：struct.model.grid')
    },
  }
  const disposeDuplicate = plugin.apply(duplicateApi)
  assert.equal(typeof disposeDuplicate, 'function')
  assert.equal(notifications.at(-1)?.kind, 'error')
  assert.match(notifications.at(-1)?.message ?? '', /骨架占位/)
  disposeDuplicate()
})


/* ─────────────────────────── 轴线参照（ADR-0070 M3） ─────────────────────────── */

/** 一个 JSON 响应替身（`response.ok` / `json` / `text` 三个字段就够）。 */
function jsonResponse(body, ok = true, status = ok ? 200 : 500) {
  return {
    ok,
    status,
    json: async () => body,
    text: async () => JSON.stringify(body),
  }
}

/** 假 fetch：只认两条只读端点，记录每次请求的 URL 与 init。 */
function createAxisFetch({ axes = [], geometry = [] } = {}) {
  const calls = []
  const fetchImpl = async (url, init) => {
    calls.push({ url: String(url), init })
    if (String(url) === '/api/struct/axes') {
      return jsonResponse({ ok: true, axes, nextAxisId: axes.length + 1 })
    }
    if (String(url) === '/api/struct/state') {
      return jsonResponse({ axesGeometry: geometry })
    }
    return jsonResponse({ ok: false }, false, 404)
  }
  return { fetchImpl, calls }
}

/** 预览用 0..10 × 0..10 的轴网：映射后的坐标是整数，断言不必吃浮点尾巴。 */
function squarePreview() {
  return {
    ...samplePreview(),
    axisX: [0, 10],
    axisY: [0, 10],
  }
}

/** SVG 里的轴线参照路径（SVG 的 class 走 setAttribute，替身不映射到 className）。 */
function axisPaths(root) {
  const svg = findByTag(root, 'svg')[0]
  return collectElements(
    svg,
    (element) =>
      element.tagName === 'PATH' && element.getAttribute('data-role') === 'axis-reference',
  )
}

test('轴线参照：与网格同一映射（世界 y → SVG y 向下）、闭合曲线收口、隐藏不画', async () => {
  const doc = createStubDocument()
  const { source, calls } = createGenerationSource({
    preview: () => ({ ok: true, preview: squarePreview() }),
  })
  const { fetchImpl, calls: fetchCalls } = createAxisFetch({
    axes: [
      { id: 1, name: 'A1', visible: true, curve: { kind: 'line' } },
      // 文档 visible=false：即使采样点还在，也不画。
      { id: 2, name: 'A2', visible: false, curve: { kind: 'line' } },
      { id: 3, name: 'A3', visible: true, curve: { kind: 'polyline' } },
    ],
    geometry: [
      { id: 1, visible: true, closed: false, points: [[0, 0, 0], [5, 10, 0]] },
      { id: 2, visible: true, closed: false, points: [[1, 1, 0], [2, 2, 0]] },
      { id: 3, visible: true, closed: true, points: [[2, 2, 0], [8, 2, 0], [8, 8, 0]] },
    ],
  })
  const { api, host } = makeApi(doc, source)
  const handle = openGenerateDialog(api, { source, debounceMs: 1, fetchImpl })
  await flush(20)

  const paths = axisPaths(host.last().body)
  assert.equal(paths.length, 2, '只画文档里可见的 2 条轴线')
  assert.equal(paths[0].getAttribute('data-axis-id'), '1')
  // 预览平面是 16..264 / 12..112；世界 (0,0) → (16,12)，(5,10) → (140,112)。
  // 世界 y 增大 = SVG y 向下（与网格线的 mapY 同一份），不是“y 向上”。
  assert.equal(paths[0].getAttribute('d'), 'M 16 12 L 140 112')
  assert.equal(paths[1].getAttribute('data-axis-id'), '3')
  assert.match(paths[1].getAttribute('d'), /Z$/, 'closed=true 的曲线必须收口')

  const note = byClass(host.last().body, 'gen-preview-note')
  assert.match(note.textContent, /参照：2 条轴线/)
  // 只读：预演请求没有多出轴线字段，统计仍是服务端给的那份。
  assert.equal('axes' in calls.preview[0], false)
  assert.equal(calls.preview.length, 1)
  assert.match(byClass(host.last().body, 'gen-summary-counts').textContent, /48 节点/)

  // 两条端点各读一次（GET，带 accept 头）。
  assert.deepEqual(
    fetchCalls.map((call) => call.url).sort(),
    ['/api/struct/axes', '/api/struct/state'],
  )
  for (const call of fetchCalls) {
    assert.equal(call.init?.headers?.accept, 'application/json')
  }
  handle.close()
})

test('轴线参照：0 条可画轴线时不画路径、不显示图例', async () => {
  const doc = createStubDocument()
  const { source } = createGenerationSource({
    preview: () => ({ ok: true, preview: squarePreview() }),
  })
  const { fetchImpl } = createAxisFetch({ axes: [], geometry: [] })
  const { api, host } = makeApi(doc, source)
  const handle = openGenerateDialog(api, { source, debounceMs: 1, fetchImpl })
  await flush(20)

  assert.equal(axisPaths(host.last().body).length, 0)
  assert.doesNotMatch(byClass(host.last().body, 'gen-preview-note').textContent, /参照/)
  // 预览本身照常显示。
  assert.match(byClass(host.last().body, 'gen-summary-counts').textContent, /48 节点/)
  handle.close()
})

test('轴线参照：端点失败静默降级，生成预览不受影响', async () => {
  const doc = createStubDocument()
  const { source, calls } = createGenerationSource({
    preview: () => ({ ok: true, preview: squarePreview() }),
  })
  const fetchImpl = async () => {
    throw new Error('network down')
  }
  const { api, host } = makeApi(doc, source)
  const handle = openGenerateDialog(api, { source, debounceMs: 1, fetchImpl })
  await flush(20)

  assert.equal(axisPaths(host.last().body).length, 0)
  assert.doesNotMatch(byClass(host.last().body, 'gen-preview-note').textContent, /参照/)
  assert.equal(calls.preview.length, 1)
  // 生成按钮仍然可用：参照层不是生成的前置条件。
  assert.equal(byClass(host.last().footer, 'gen-generate').disabled, false)
  handle.close()
})
