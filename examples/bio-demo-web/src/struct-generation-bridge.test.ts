/**
 * 桥接层**生成命令**的契约测试。
 *
 * 锁三件事：
 *
 *  1. 预览与生成都走服务端（前端不复制公式），请求体只带参数；
 *  2. 生成成功后的顺序是 **generate → open → reload**：只生成不打开，
 *     用户看到的仍是旧模型；只打开不重读，面板仍显示旧快照；
 *  3. 任何一步失败都折成 `{ ok: false, error }`，**不抛**——对话框要
 *     保持打开并显示原因，而不是让按钮点了没反应。
 *
 * 用假 `fetch` 与假数据源：这层的价值在"发什么请求、按什么顺序、失败怎么
 * 表达"，真实生成的数值由 `generate-endpoint.test.ts` 用真生成器覆盖。
 */

import assert from 'node:assert/strict'
import { test } from 'node:test'

import { setLocale } from '@building-in-one/bio-i18n'

import {
  DOCUMENT_REPLACED_EVENT,
  createHttpStructWorkbenchSource,
  createStructGenerationClient,
  createStructUndoClient,
  createStructWorkbenchSource,
  dispatchDocumentReplaced,
  parseHistoryState,
} from '../public/struct-workbench-bridge.js'

/**
 * 桥接返回值的公开形状。
 *
 * `public/*.js` 是浏览器原生模块，没有 `.d.ts`；`allowJs` 推断会把
 * `ok` 推成 `boolean`（不是字面量），于是 union 收窄失效。这里按桥接层
 * 文件头声明的契约写一份测试侧形状——断言依据是 `generate()` 的 JSDoc，
 * 不是把运行时未知值硬说成某个类型。
 */
interface PreviewResultShape {
  readonly ok: boolean
  readonly preview?: {
    readonly nodes: number
    readonly members: number
  }
  readonly error?: { readonly code: string; readonly message: string; readonly field: string }
}

interface GenerateResultShape {
  readonly ok: boolean
  readonly report?: { readonly nodes: number; readonly members: number }
  readonly analysisBlocked?: boolean
  readonly error?: { readonly code: string; readonly message: string; readonly field: string }
}

/** 一次假请求的记录。 */
interface RecordedCall {
  readonly url: string
  readonly init: { readonly method?: string; readonly body?: string }
}

/** 假 `fetch`：按 URL 顺序返回预置响应，并记录请求体。 */
function createFakeFetch(
  handler: (url: string, body: Record<string, unknown>) => { status: number; payload: unknown } | 'throw',
): { fetch: typeof fetch; calls: RecordedCall[] } {
  const calls: RecordedCall[] = []
  const fake = async (input: unknown, init?: { method?: string; body?: string }) => {
    const url = String(input)
    const parsed =
      typeof init?.body === 'string' && init.body !== ''
        ? (JSON.parse(init.body) as Record<string, unknown>)
        : {}
    calls.push({ url, init: init ?? {} })
    const outcome = handler(url, parsed)
    if (outcome === 'throw') throw new Error('网络断了')
    return {
      ok: outcome.status >= 200 && outcome.status < 300,
      status: outcome.status,
      json: async () => outcome.payload,
    }
  }
  // 断言说明：假 fetch 只实现本模块用到的两个字段；`fetch` 的完整签名
  // （RequestInfo / AbortSignal / 流式响应）与这层无关，断言只为过类型检查。
  return { fetch: fake as unknown as typeof fetch, calls }
}

/** 生成成功的服务端响应（形状与 `POST /api/struct/generate` 一致）。 */
const GENERATE_OK = {
  document: { formatVersion: 7, name: '新工程', members: [] },
  report: { nodes: 48, members: 87, supports: 12, slabs: 0, stories: 3, notes: [] },
  analysisBlocked: false,
}

test('预演：POST /api/struct/preview-generate，只带 options，返回 preview', async () => {
  const preview = {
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
  const { fetch: fakeFetch, calls } = createFakeFetch(() => ({
    status: 200,
    payload: { preview },
  }))
  const client = createStructGenerationClient({ fetch: fakeFetch })

  const result = (await client.previewGeneration({
    axisX: { spans: [6, 6, 6] },
  })) as unknown as PreviewResultShape

  assert.equal(result.ok, true)
  assert.deepEqual(result.preview, preview)
  assert.equal(calls.length, 1)
  assert.equal(calls[0]?.url, '/api/struct/preview-generate')
  assert.equal(JSON.parse(calls[0]?.init.body ?? '{}').options.axisX.spans.length, 3)
})

test('预演 400：把服务端的 code/message/field 原样交给对话框', async () => {
  const { fetch: fakeFetch } = createFakeFetch(() => ({
    status: 400,
    payload: {
      error: {
        code: 'generation-failed',
        message: 'X 向第 2 跨跨度必须为正，当前 0（单位：米）。',
        field: 'axisX.spans[1]',
      },
    },
  }))
  const client = createStructGenerationClient({ fetch: fakeFetch })

  const result = (await client.previewGeneration({
    axisX: { spans: [6, 0, 6] },
  })) as unknown as PreviewResultShape

  assert.equal(result.ok, false)
  assert.equal(result.error?.code, 'generation-failed')
  assert.equal(result.error?.field, 'axisX.spans[1]')
  assert.match(result.error?.message ?? '', /第 2 跨/)
})

test('生成：顺序是 generate → open → reload，且打开后带 analysisBlocked', async () => {
  let reloads = 0
  const source = {
    reload: async () => {
      reloads += 1
    },
  }
  const { fetch: fakeFetch, calls } = createFakeFetch((url) => {
    if (url.endsWith('/api/struct/generate')) {
      return { status: 200, payload: GENERATE_OK }
    }
    if (url.endsWith('/api/struct/open')) {
      return { status: 200, payload: { ok: true, analysisBlocked: false, issues: [] } }
    }
    throw new Error(`未预期的请求：${url}`)
  })
  const client = createStructGenerationClient({ fetch: fakeFetch, source })

  const result = (await client.generate({
    axisX: { spans: [6, 6, 6] },
  })) as unknown as GenerateResultShape

  assert.equal(result.ok, true)
  assert.equal(result.report?.members, 87)
  assert.equal(result.analysisBlocked, false)
  assert.equal(reloads, 1, '生成后必须重读快照，否则面板仍是旧模型')
  assert.deepEqual(
    calls.map((call) => call.url),
    ['/api/struct/generate', '/api/struct/open'],
  )
  // 生成请求不带 document：对话框是 replace 流程（服务端从零建），
  // 把整份旧文档传上去既浪费也会被旧文档的格式问题挡住。
  assert.equal('document' in JSON.parse(calls[0]?.init.body ?? '{}'), false)
  const openBody = JSON.parse(calls[1]?.init.body ?? '{}')
  assert.deepEqual(openBody.document, GENERATE_OK.document)
  assert.equal(openBody.mode, 'editable')
})

test('生成成功但打开失败：不返回成功（用户看不到的模型等于没生成）', async () => {
  let reloads = 0
  const source = {
    reload: async () => {
      reloads += 1
    },
  }
  const { fetch: fakeFetch } = createFakeFetch((url) => {
    if (url.endsWith('/api/struct/generate')) return { status: 200, payload: GENERATE_OK }
    return {
      status: 400,
      payload: { error: { code: 'invalid-document', message: '文档不合格', field: 'document' } },
    }
  })
  const client = createStructGenerationClient({ fetch: fakeFetch, source })

  const result = (await client.generate({})) as unknown as GenerateResultShape

  assert.equal(result.ok, false)
  assert.equal(result.error?.code, 'invalid-document')
  assert.match(result.error?.message ?? '', /模型已生成，但载入工作台失败/)
  assert.equal(reloads, 0, '打开失败时不该刷新面板（没有新快照可读）')
})

test('生成响应缺 report / 网络异常：都返回 ok:false，不抛', async () => {
  const missingReport = createFakeFetch(() => ({ status: 200, payload: { document: {} } }))
  const clientA = createStructGenerationClient({ fetch: missingReport.fetch })
  const resultA = (await clientA.generate({})) as unknown as GenerateResultShape
  assert.equal(resultA.ok, false)
  assert.equal(resultA.error?.code, 'invalid-response')

  const broken = createFakeFetch(() => 'throw')
  const clientB = createStructGenerationClient({ fetch: broken.fetch })
  const resultB = (await clientB.generate({})) as unknown as GenerateResultShape
  assert.equal(resultB.ok, false)
  assert.equal(resultB.error?.code, 'network-error')
  assert.match(resultB.error?.message ?? '', /网络断了/)
})

test('HTTP 数据源：生成命令挂在同一个源上，布尔 getter 不被展开成快照', async () => {
  const { fetch: fakeFetch } = createFakeFetch(() => ({ status: 200, payload: { preview: {} } }))
  // 断言说明：`createStructGenerationClient` 用 defineProperties 挂上去的两个
  // 方法，JS 的返回类型推断看不到；这里按桥接层契约补一份测试侧形状。
  const source = createHttpStructWorkbenchSource({ fetch: fakeFetch }) as unknown as {
    readonly previewGeneration?: unknown
    readonly generate?: unknown
    readonly stale: boolean
  }

  assert.equal(typeof source.previewGeneration, 'function')
  assert.equal(typeof source.generate, 'function')
  // 首屏未读：`stale` 必须是实时 getter（true），而不是被对象展开固定下来的值。
  assert.equal(source.stale, true)
})

/* ───────────────── 文档替换广播：视口重拉的事件链路 ───────────────── */

test('生成成功后广播 bio:document-replaced，且发生在 reload 之后', async () => {
  const order: string[] = []
  const source = {
    reload: async () => {
      order.push('reload')
    },
  }
  const { fetch: fakeFetch } = createFakeFetch((url) => {
    if (url.endsWith('/api/struct/generate')) return { status: 200, payload: GENERATE_OK }
    return { status: 200, payload: { ok: true, analysisBlocked: false, issues: [] } }
  })
  const client = createStructGenerationClient({
    fetch: fakeFetch,
    source,
    notifyDocumentReplaced: (detail: { origin: string }) => {
      order.push(`notify:${detail.origin}`)
    },
  })

  const result = (await client.generate({})) as unknown as GenerateResultShape

  assert.equal(result.ok, true)
  // 先 reload（面板读到新快照）再广播：监听方重拉 /api/state 时服务端已经切好文档。
  assert.deepEqual(order, ['reload', 'notify:workbench'])
})

test('Node（没有 window）里 dispatchDocumentReplaced 安全地什么都不做', () => {
  // 本测试跑在 Node：没有 window，返回 false 而不是抛 "window is not defined"。
  assert.equal(dispatchDocumentReplaced({ origin: 'workbench' }), false)
  assert.equal(DOCUMENT_REPLACED_EVENT, 'bio:document-replaced')
})

test('撤销成功：POST /api/struct/undo → reload → 广播（视口回到撤销后的文档）', async () => {
  const details: string[] = []
  let reloads = 0
  const source = {
    reload: async () => {
      reloads += 1
    },
  }
  const { fetch: fakeFetch, calls } = createFakeFetch(() => ({
    status: 200,
    payload: { ok: true, origin: 'fixture', members: 4, document: { guid: 'g', name: '门式刚架' } },
  }))
  const client = createStructUndoClient({
    fetch: fakeFetch,
    source,
    notifyDocumentReplaced: (detail: { origin: string }) => {
      details.push(detail.origin)
    },
  })

  const result = (await client.undo()) as unknown as {
    ok: boolean
    origin?: string
    members?: number
  }

  assert.equal(result.ok, true)
  assert.equal(result.origin, 'fixture')
  assert.equal(result.members, 4)
  assert.equal(calls.length, 1)
  assert.equal(calls[0]?.url, '/api/struct/undo')
  assert.equal(calls[0]?.init.method, 'POST')
  assert.equal(reloads, 1, '撤销后面板也要重读快照（树回到 4 构件）')
  assert.deepEqual(details, ['fixture'], '视口要按撤销后的来源重拉几何')
})

test('撤销被拒绝（409）：把服务端原因原样交给界面，不 reload、不广播', async () => {
  let reloads = 0
  let notified = 0
  const source = {
    reload: async () => {
      reloads += 1
    },
  }
  const { fetch: fakeFetch } = createFakeFetch(() => ({
    status: 409,
    payload: {
      ok: false,
      error: {
        code: 'nothing-to-undo',
        message: '没有可撤销的操作：撤销只覆盖"用生成结果替换当前模型"这一步。',
        field: 'document',
      },
    },
  }))
  const client = createStructUndoClient({
    fetch: fakeFetch,
    source,
    notifyDocumentReplaced: () => {
      notified += 1
    },
  })

  const result = (await client.undo()) as unknown as {
    ok: boolean
    error?: { code: string; message: string }
  }

  assert.equal(result.ok, false)
  assert.equal(result.error?.code, 'nothing-to-undo')
  assert.match(result.error?.message ?? '', /没有可撤销的操作/)
  assert.equal(reloads, 0)
  assert.equal(notified, 0)
})


/* ───────────────────────── 撤销 / 重做历史状态 ───────────────────────── */

test('parseHistoryState：fail-closed 读两栈，标签只接受非空字符串', () => {
  for (const value of [undefined, null, {}, 'x', [], { canUndo: 'true', canRedo: 1 }]) {
    assert.deepEqual(parseHistoryState(value), {
      canUndo: false,
      canRedo: false,
      undoSteps: 0,
      redoSteps: 0,
    })
  }
  assert.deepEqual(
    parseHistoryState({
      canUndo: true,
      canRedo: true,
      undoLabel: '删除构件 #5',
      redoLabel: '  ',
      undoSteps: 2,
      redoSteps: 1,
    }),
    {
      canUndo: true,
      canRedo: true,
      undoLabel: '删除构件 #5',
      undoSteps: 2,
      redoSteps: 1,
    },
  )
})

test('数据源 history getter：读快照里的 history；reset 后回到"两栈都空"', async () => {
  const source = createStructWorkbenchSource({
    load: async () => ({
      document: { formatVersion: 7, name: '门式刚架', members: [] },
      history: { canUndo: true, canRedo: false, undoLabel: '修改构件 B1（#2）的细分段数' },
    }),
  })
  await source.ready()
  assert.deepEqual(source.history, {
    canUndo: true,
    canRedo: false,
    undoLabel: '修改构件 B1（#2）的细分段数',
    undoSteps: 0,
    redoSteps: 0,
  })
  source.reset()
  assert.deepEqual(source.history, {
    canUndo: false,
    canRedo: false,
    undoSteps: 0,
    redoSteps: 0,
  })
})

test('重做成功：POST /api/struct/redo → reload → 广播（视口回到重做后的文档）', async () => {
  const details: string[] = []
  let reloads = 0
  const source = {
    reload: async () => {
      reloads += 1
    },
  }
  const { fetch: fakeFetch, calls } = createFakeFetch(() => ({
    status: 200,
    payload: {
      ok: true,
      direction: 'redo',
      label: '删除构件 #5',
      canUndo: true,
      canRedo: false,
      origin: 'workbench',
      members: 5,
    },
  }))
  const client = createStructUndoClient({
    fetch: fakeFetch,
    source,
    notifyDocumentReplaced: (detail: { origin: string }) => {
      details.push(detail.origin)
    },
  })

  const result = (await client.redo()) as unknown as {
    ok: boolean
    direction?: string
    label?: string
    canUndo?: boolean
    canRedo?: boolean
    members?: number
  }

  assert.equal(result.ok, true)
  assert.equal(result.direction, 'redo')
  assert.equal(result.label, '删除构件 #5')
  assert.equal(result.canUndo, true)
  assert.equal(result.canRedo, false)
  assert.equal(result.members, 5)
  assert.equal(calls.length, 1)
  assert.equal(calls[0]?.url, '/api/struct/redo')
  assert.equal(calls[0]?.init.method, 'POST')
  assert.equal(reloads, 1, '重做后面板也要重读快照（按钮 enabled 跟着新栈状态）')
  assert.deepEqual(details, ['workbench'], '视口按重做后的来源重拉几何')
})

test('重做被拒绝（409）：原因原样交出，不 reload、不广播', async () => {
  let reloads = 0
  let notified = 0
  const source = {
    reload: async () => {
      reloads += 1
    },
  }
  const { fetch: fakeFetch } = createFakeFetch(() => ({
    status: 409,
    payload: {
      ok: false,
      error: {
        code: 'nothing-to-redo',
        message: '没有可重做的操作：撤销之后又做过新的编辑会清空重做，或从未撤销过。',
        field: 'document',
      },
    },
  }))
  const client = createStructUndoClient({
    fetch: fakeFetch,
    source,
    notifyDocumentReplaced: () => {
      notified += 1
    },
  })

  const result = (await client.redo()) as unknown as {
    ok: boolean
    error?: { code: string; message: string }
  }

  assert.equal(result.ok, false)
  assert.equal(result.error?.code, 'nothing-to-redo')
  assert.match(result.error?.message ?? '', /没有可重做的操作/)
  assert.equal(reloads, 0)
  assert.equal(notified, 0)
})

test('生成文案：英文 locale 下缺 preview 的错误为英文，切回中文恢复', async () => {
  setLocale('en-US')
  try {
    const fake = createFakeFetch(() => ({ status: 200, payload: {} }))
    const result = (await createStructGenerationClient({
      fetch: fake.fetch,
    }).previewGeneration({})) as unknown as {
      ok: boolean
      error?: { message: string }
    }
    assert.equal(result.ok, false)
    assert.match(result.error?.message ?? '', /lacks a preview field/u)
    assert.match(result.error?.message ?? '', /POST \/api\/struct\/preview-generate/u)
  } finally {
    setLocale('zh-CN')
  }
  const fake = createFakeFetch(() => ({ status: 200, payload: {} }))
  const result = (await createStructGenerationClient({
    fetch: fake.fetch,
  }).previewGeneration({})) as unknown as {
    ok: boolean
    error?: { message: string }
  }
  assert.match(result.error?.message ?? '', /缺少 preview 字段/u)
})
