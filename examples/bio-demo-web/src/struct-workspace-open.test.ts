/**
 * 宿主"打开工作区 → 交给结构工作台"的契约测试。
 *
 * 这组用例锁的是**用户看到的界面流程**，不是某个函数被调用过：
 *
 * ```
 * 清空 → GET /api/state（完整文档）→ POST /api/struct/open（editable）
 *      → GET /api/struct/state（reload）→ 状态栏 / 横幅
 * ```
 *
 * 磁盘项目（`origin=workspace`）在 POST 时不带 document，改发
 * `fromWorkspace:true`；夹具仍上传 `/api/state` 刚给的同一份正文。
 *
 * 三个容易做错、一旦做错就静默的地方：
 *
 *  1. **顺序**：必须"先清空、再打开、最后重读快照"。顺序错了会短暂显示
 *     上一个工作区的树，或者面板永远停在旧快照上；
 *  2. **失败不中断**：`POST /open` 400 之后仍要重读快照并显示失败原因，
 *     不能因为一次打开失败就让面板停在"加载中"；
 *  3. **只读状态**：`analysisBlocked: true` 必须在状态栏与持久横幅上说出
 *     "只能编辑"，而不是让用户以为还能求解。
 *
 * `fetch` 用真实的 `Response` 对象（Node 有），不 mock 响应形状——否则
 * "夹具与真实 Response 不一致"这类错误测不出来。
 */

import assert from 'node:assert/strict'

import { setLocale } from '@building-in-one/bio-i18n'
import { test } from 'node:test'

import type { StructSnapshot } from './struct-snapshot.ts'
import {
  LAST_WORKSPACE_STORAGE_KEY,
  clearLastWorkspace,
  createWorkspaceOpener,
  describeWorkbenchStatus,
  projectDocumentOfState,
  readLastWorkspace,
  readWorkbenchState,
  rememberLastWorkspace,
  resolveStartupWorkspace,
  selectStatusText,
  shouldAutoOpen,
  summarizeIssues,
} from '../public/struct-workspace-open.js'

/* ────────────────────────────── 假 HTTP ────────────────────────────── */

interface FetchCall {
  readonly url: string
  readonly method: string
  readonly body: string | undefined
}

type Handler = (call: FetchCall) => Response

/**
 * 一个最小 fetch：把 `/api/state` 与 `/api/struct/open` 分派给两个处理器，
 * 并记录每一次调用（顺序与请求体都要能断言）。
 */
function makeFetch(handlers: { state: Handler; open: Handler }): {
  impl: typeof fetch
  calls: FetchCall[]
} {
  const calls: FetchCall[] = []
  const impl = async (
    input: Parameters<typeof fetch>[0],
    init?: Parameters<typeof fetch>[1],
  ): Promise<Response> => {
    const url =
      typeof input === 'string' ? input : input instanceof URL ? input.href : String(input)
    const method = init?.method ?? 'GET'
    const body = typeof init?.body === 'string' ? init.body : undefined
    const call: FetchCall = { url, method, body }
    calls.push(call)
    if (method === 'POST') return handlers.open(call)
    return handlers.state(call)
  }
  return { impl, calls }
}

/** 一个 JSON 响应（`body` 原样 `JSON.stringify`，与真实服务一致）。 */
function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'content-type': 'application/json; charset=utf-8' },
  })
}

/* ──────────────────────────── 假数据源 ──────────────────────────── */

/**
 * 结构工作台数据源替身：与 `public/struct-workbench-bridge.js` 的只读面同形，
 * 但状态由用例控制。`next` 是"下一次 reload 要装进来的快照"。
 */
interface FakeSnapshot {
  document: unknown
  documentError: string | null
  documentIssues: readonly unknown[] | undefined
  analysisBlocked: boolean
  /** `undefined` = 读不到（旧宿主 / 禁止分析）。显式 `| undefined` 让
   *  `Partial<FakeSnapshot>` 在 `exactOptionalPropertyTypes` 下仍能覆盖它。 */
  derivationFingerprint: string | undefined
  run: unknown
}

function readySnapshot(overrides: Partial<FakeSnapshot> = {}): FakeSnapshot {
  return {
    document: { name: '门式刚架' },
    documentError: null,
    documentIssues: [],
    analysisBlocked: false,
    derivationFingerprint: 'default/v31',
    run: { elapsedMs: 24, derivedFingerprint: 'default/v31', inputHash: 'c28aa44e' },
    ...overrides,
  }
}

function fakeSource(initial: FakeSnapshot = readySnapshot()) {
  let current = initial
  return {
    /** 下一次 `reload()` 装入的快照。 */
    next: null as FakeSnapshot | null,
    calls: [] as string[],
    document() {
      if (current.document === null) {
        throw new Error(current.documentError ?? '尚未打开项目文档')
      }
      return current.document
    },
    result() {
      return current.run
    },
    documentIssues() {
      return current.documentIssues
    },
    get derivationFingerprint() {
      return current.derivationFingerprint
    },
    get analysisBlocked() {
      return current.analysisBlocked
    },
    reload() {
      this.calls.push('reload')
      if (this.next !== null) {
        current = this.next
        this.next = null
      }
      return Promise.resolve()
    },
    reset() {
      this.calls.push('reset')
      current = {
        document: null,
        documentError: '结构工作台快照尚未载入（宿主正在读取 /api/struct/state）。',
        documentIssues: undefined,
        analysisBlocked: true,
        derivationFingerprint: undefined,
        run: undefined,
      }
    },
  }
}

/** 收集通知与状态栏文案。 */
function recorder() {
  const messages: string[] = []
  const statuses: string[] = []
  const banners: (string | null)[] = []
  return {
    messages,
    statuses,
    banners,
    notify: (message: string, kind?: string) => {
      messages.push(`${kind ?? 'info'}：${message}`)
    },
    setStatus: (text: string) => {
      statuses.push(text)
    },
    showBanner: (text: string | null) => {
      banners.push(text)
    },
  }
}

/* ────────────────────────────── 成功路径 ────────────────────────────── */

test('打开：清空 → 取完整文档 → editable 打开 → 重读快照，顺序与请求体都对', async () => {
  const document = { formatVersion: 3, name: '门式刚架', members: [] }
  const { impl, calls } = makeFetch({
    state: () => jsonResponse({ projectDocument: document, document: { name: '门式刚架' } }),
    open: () => jsonResponse({ ok: true, mode: 'editable', analysisBlocked: false, issues: [], documentIssues: [] }),
  })
  const source = fakeSource()
  source.next = readySnapshot()
  const log = recorder()

  const opener = createWorkspaceOpener({
    source,
    fetch: impl,
    notify: log.notify,
    setStatus: log.setStatus,
    showBanner: log.showBanner,
  })
  const result = await opener.open('portal-frame')

  // 请求顺序：先 GET 完整文档，再 POST 打开；打开的是**完整文档**而不是摘要。
  assert.deepEqual(
    calls.map((call) => `${call.method} ${call.url}`),
    ['GET /api/state?workspace=portal-frame', 'POST /api/struct/open'],
  )
  const posted = JSON.parse(calls[1]?.body ?? '{}') as {
    document?: unknown
    mode?: unknown
    workspace?: unknown
  }
  assert.equal(posted.mode, 'editable', '打开模式必须是 editable：坏文档要能进编辑器')
  assert.deepEqual(posted.document, document, 'POST 的 document 必须是完整 ProjectDocument')
  assert.equal(
    posted.workspace,
    'portal-frame',
    '打开请求必须带上 workspace：服务端据此登记归属，磁盘项目保存才知道写回哪个目录',
  )

  // 数据源动作：先清空（不显示上一个工作区的树），打开后再 reload。
  assert.deepEqual(source.calls, ['reset', 'reload'])

  assert.equal(result.opened, true)
  assert.equal(result.documentLoaded, true)
  assert.equal(result.analysisBlocked, false)
  assert.equal(result.openError, null)

  const status = log.statuses[log.statuses.length - 1]
  assert.ok(status !== undefined)
  assert.match(status, /派生 default\/v31/)
  assert.match(status, /已求解（结果最新，耗时 24 ms）/)
  assert.match(status, /⚠ 0 个提示/)
  assert.doesNotMatch(status, /只能编辑/)
  // 成功时不应有错误通知；横幅被清空（null）。
  assert.deepEqual(
    log.messages.filter((message) => message.startsWith('error')),
    [],
  )
  assert.equal(log.banners[log.banners.length - 1], null)
})

test('打开磁盘项目：按 workspace 由服务端取正文，不再 POST 十几 MB 的 projectDocument', async () => {
  const document = { formatVersion: 10, name: '大型磁盘项目', members: [] }
  const { impl, calls } = makeFetch({
    state: () =>
      jsonResponse({
        projectDocument: document,
        origin: 'workspace',
        document: { name: '大型磁盘项目' },
      }),
    open: () =>
      jsonResponse({ ok: true, mode: 'editable', analysisBlocked: false, issues: [], documentIssues: [] }),
  })
  const source = fakeSource()
  source.next = readySnapshot()
  const log = recorder()

  const opener = createWorkspaceOpener({
    source,
    fetch: impl,
    notify: log.notify,
    setStatus: log.setStatus,
    showBanner: log.showBanner,
  })
  const result = await opener.open('fs:大型磁盘项目')

  assert.deepEqual(
    calls.map((call) => call.method),
    ['GET', 'POST'],
  )
  assert.match(calls[0]?.url ?? '', /^\/api\/state\?workspace=/u)
  assert.equal(calls[1]?.url, '/api/struct/open')
  const posted = JSON.parse(calls[1]?.body ?? '{}') as {
    document?: unknown
    mode?: unknown
    workspace?: unknown
    fromWorkspace?: unknown
  }
  assert.equal(posted.fromWorkspace, true, '磁盘项目必须走 fromWorkspace 服务端取正文')
  assert.equal(posted.document, undefined, '磁盘项目不能再把完整正文 POST 回来')
  assert.equal(posted.workspace, 'fs:大型磁盘项目')
  assert.equal(posted.mode, 'editable')
  assert.equal(result.opened, true)
  assert.equal(result.documentLoaded, true)
  assert.equal(result.openError, null)
})

test('打开磁盘项目：服务端按 workspace 打开失败时回退到上传已读到的正文', async () => {
  const document = { formatVersion: 10, name: '回退磁盘项目', members: [] }
  const { impl, calls } = makeFetch({
    state: () =>
      jsonResponse({
        projectDocument: document,
        origin: 'workspace',
        document: { name: '回退磁盘项目' },
      }),
    open: (call) => {
      const body = JSON.parse(call.body ?? '{}') as { fromWorkspace?: unknown }
      if (body.fromWorkspace === true) {
        return jsonResponse({ error: '工作区不是磁盘项目，不能由服务端按 workspace 打开' }, 400)
      }
      return jsonResponse({
        ok: true,
        mode: 'editable',
        analysisBlocked: false,
        issues: [],
        documentIssues: [],
      })
    },
  })
  const source = fakeSource()
  source.next = readySnapshot()
  const log = recorder()

  const opener = createWorkspaceOpener({
    source,
    fetch: impl,
    notify: log.notify,
    setStatus: log.setStatus,
    showBanner: log.showBanner,
  })
  const result = await opener.open('fs:回退磁盘项目')

  assert.deepEqual(
    calls.map((call) => call.method),
    ['GET', 'POST', 'POST'],
    '先尝试服务端取正文；失败后回退为上传正文',
  )
  const first = JSON.parse(calls[1]?.body ?? '{}') as { fromWorkspace?: unknown; document?: unknown }
  assert.equal(first.fromWorkspace, true)
  assert.equal(first.document, undefined)
  const fallback = JSON.parse(calls[2]?.body ?? '{}') as { fromWorkspace?: unknown; document?: unknown }
  assert.equal(fallback.fromWorkspace, undefined)
  assert.deepEqual(fallback.document, document)
  assert.equal(result.opened, true)
  assert.equal(result.openError, null)
})

test('打开：同一份文档再次打开不重发请求（重开工作台会清掉刚算出的结果）', async () => {
  const { impl, calls } = makeFetch({
    state: () => jsonResponse({ projectDocument: { name: '门式刚架' } }),
    open: () => jsonResponse({ ok: true, analysisBlocked: false, issues: [], documentIssues: [] }),
  })
  const source = fakeSource()
  const log = recorder()
  const opener = createWorkspaceOpener({ source, fetch: impl, notify: log.notify, setStatus: log.setStatus })

  await opener.open('portal-frame')
  const afterFirst = calls.length
  source.next = readySnapshot()
  await opener.open('portal-frame')
  assert.equal(calls.length, afterFirst, '已打开的同一工作区不应再发 GET/POST')

  // 换一个工作区则必须真的再打开一次（工作台当前文档要换掉）。
  source.next = readySnapshot({ document: { name: '悬臂梁' } })
  await opener.open('cantilever')
  assert.equal(calls.length, afterFirst + 2)
  assert.match(calls[calls.length - 1]?.url ?? '', /^\/api\/struct\/open$/)
})

test('打开：另一个工作区还在打开时，切回已打开过的那个要排队而不是直接复用', async () => {
  // 场景：A 已打开 → 用户切到 B（打开还在路上）→ 立刻切回 A。
  // 若此时凭"last 是 A"直接复用，B 的打开稍后落地，工作台里会停在 B，
  // 而界面选中的是 A——典型的"选的与看到的不一致"。
  const calls: FetchCall[] = []
  const gate: { release: (() => void) | null } = { release: null }
  let stateCalls = 0
  const impl = async (
    input: Parameters<typeof fetch>[0],
    init?: Parameters<typeof fetch>[1],
  ): Promise<Response> => {
    const url = typeof input === 'string' ? input : String(input)
    const method = init?.method ?? 'GET'
    calls.push({ url, method, body: typeof init?.body === 'string' ? init.body : undefined })
    if (method === 'POST') return jsonResponse({ ok: true, analysisBlocked: false, issues: [], documentIssues: [] })
    stateCalls += 1
    if (stateCalls === 1) return jsonResponse({ projectDocument: { name: '门式刚架' } })
    if (stateCalls === 2) {
      // 第二次 GET（切到 B）挂起，直到用例放行。
      await new Promise<void>((resolve) => {
        gate.release = resolve
      })
      return jsonResponse({ projectDocument: { name: '悬臂梁' } })
    }
    // 第三次 GET（切回 A）：B 已经落地，直接返回 A 的文档。
    return jsonResponse({ projectDocument: { name: '门式刚架' } })
  }
  const source = fakeSource()
  const log = recorder()
  const opener = createWorkspaceOpener({ source, fetch: impl, notify: log.notify, setStatus: log.setStatus })

  await opener.open('portal-frame')
  const openB = opener.open('cantilever')

  let aSettled = false
  const openA = opener.open('portal-frame').then((result) => {
    aSettled = true
    return result
  })
  // 让微任务跑一轮：A 的打开必须还在等 B，而不是立刻拿 last 返回。
  await Promise.resolve()
  assert.equal(aSettled, false, 'B 还在打开时，切回 A 不能直接复用上一次结果')

  assert.ok(gate.release !== null)
  gate.release()
  await openB
  const resultA = await openA
  assert.equal(aSettled, true)

  // A → B → A 三次打开，最后一次落地的必须是 A（队列保证"最后点的赢"）。
  assert.deepEqual(
    calls.filter((call) => call.method === 'POST').map((call) => JSON.parse(call.body ?? '{}').document?.name),
    ['门式刚架', '悬臂梁', '门式刚架'],
  )
  assert.equal(resultA.workspaceId, 'portal-frame')
  assert.equal(resultA.opened, true)
})

/* ────────────────────────────── 失败路径 ────────────────────────────── */

test('打开失败：400 + issues → 通知可见、仍重读快照、状态与横幅不静默', async () => {
  const brokenIssues = [
    { code: 'material-E-invalid', severity: 'error', message: '材料 E 必须为正，请修正 1 号材料' },
    { code: 'section-width-invalid', severity: 'error', message: '截面宽度必须为正' },
  ]
  const { impl } = makeFetch({
    state: () => jsonResponse({ projectDocument: { name: '门式刚架' } }),
    open: () =>
      jsonResponse(
        {
          ok: false,
          error: '文档不可自洽：存在 2 个 error，已拒绝打开。',
          issues: brokenIssues,
        },
        400,
      ),
  })
  const source = fakeSource()
  // 虽然打开被拒，但工作台里可能还留着上一份文档：这里模拟"打不开"的文档状态。
  source.next = readySnapshot({
    document: null,
    documentError: '文档不可自洽：存在 2 个 error，已拒绝打开。',
    analysisBlocked: true,
    run: undefined,
    derivationFingerprint: undefined,
    documentIssues: undefined,
  })
  const log = recorder()

  const opener = createWorkspaceOpener({
    source,
    fetch: impl,
    notify: log.notify,
    setStatus: log.setStatus,
    showBanner: log.showBanner,
  })
  const result = await opener.open('portal-frame')

  assert.equal(result.opened, false)
  assert.equal(result.documentLoaded, true, '文档拿到了，是"打不开"而不是"读不到"')
  assert.match(result.openError ?? '', /文档不可自洽/)
  assert.deepEqual(source.calls, ['reset', 'reload'], '打开失败后仍要重读快照')

  const errors = log.messages.filter((message) => message.startsWith('error'))
  assert.equal(errors.length, 1)
  assert.match(errors[0] ?? '', /打不开文档/)
  // issues 要原样展示，不能只说"失败了"。
  assert.match(errors[0] ?? '', /material-E-invalid/)
  assert.match(errors[0] ?? '', /材料 E 必须为正/)

  const banner = log.banners[log.banners.length - 1]
  assert.ok(typeof banner === 'string' && banner.length > 0, '打不开要留一条持久横幅')
  assert.match(banner, /文档打不开/)
  assert.match(banner, /material-E-invalid/)

  const status = log.statuses[log.statuses.length - 1]
  assert.ok(status !== undefined)
  assert.match(status, /未打开文档/)
})

test('只读打开：editable 成功但 analysisBlocked → 状态栏说"只能编辑"，横幅列出问题', async () => {
  const issues = [
    { code: 'material-E-invalid', severity: 'error', message: '材料 E 必须为正' },
  ]
  const { impl } = makeFetch({
    state: () => jsonResponse({ projectDocument: { name: '门式刚架' } }),
    open: () =>
      jsonResponse({
        ok: true,
        mode: 'editable',
        analysisBlocked: true,
        issues,
        documentIssues: issues,
      }),
  })
  const source = fakeSource()
  source.next = readySnapshot({
    document: { name: '门式刚架' },
    documentIssues: issues,
    analysisBlocked: true,
    run: undefined,
    derivationFingerprint: undefined,
  })
  const log = recorder()

  const opener = createWorkspaceOpener({
    source,
    fetch: impl,
    notify: log.notify,
    setStatus: log.setStatus,
    showBanner: log.showBanner,
  })
  const result = await opener.open('portal-frame')

  assert.equal(result.opened, true)
  assert.equal(result.analysisBlocked, true)

  const status = log.statuses[log.statuses.length - 1]
  assert.ok(status !== undefined)
  assert.match(status, /^只能编辑 · /)
  assert.match(status, /⚠ 1 个提示/)
  assert.match(status, /尚未求解/, '只读文档不能显示"求解过"')

  assert.ok(
    log.messages.some((message) => /只能编辑/.test(message) && /求解\/验算已禁用/.test(message)),
    `应明确说出求解被禁用，实际：${JSON.stringify(log.messages)}`,
  )
  const banner = log.banners[log.banners.length - 1]
  assert.ok(typeof banner === 'string')
  assert.match(banner, /只能编辑/)
  assert.match(banner, /material-E-invalid/)
})

test('打开：/api/state 缺 projectDocument → 不发 POST，明确报"摘要不能当文档"', async () => {
  const { impl, calls } = makeFetch({
    // 旧版宿主只给摘要：这正是之前"面板永远空白"的形状。
    state: () => jsonResponse({ document: { formatVersion: 3, name: '门式刚架', guid: 'g' } }),
    open: () => jsonResponse({ ok: true, analysisBlocked: false, issues: [], documentIssues: [] }),
  })
  const source = fakeSource()
  source.next = readySnapshot({
    document: null,
    documentError: '尚未打开项目文档',
    run: undefined,
    derivationFingerprint: undefined,
    analysisBlocked: true,
  })
  const log = recorder()
  const opener = createWorkspaceOpener({
    source,
    fetch: impl,
    notify: log.notify,
    setStatus: log.setStatus,
    showBanner: log.showBanner,
  })
  const result = await opener.open('portal-frame')

  assert.deepEqual(
    calls.map((call) => `${call.method} ${call.url}`),
    ['GET /api/state?workspace=portal-frame'],
    '拿不到完整文档时不能拿摘要去撞一次注定失败的 POST',
  )
  assert.equal(result.opened, false)
  assert.equal(result.documentLoaded, false)
  assert.match(result.readError ?? '', /projectDocument/)
  assert.ok(log.messages.some((message) => /projectDocument/.test(message)))
  assert.deepEqual(source.calls, ['reset', 'reload'])
})

test('打开：/api/state 返回 500 → 通知原因、不发 POST、仍重读快照', async () => {
  const { impl, calls } = makeFetch({
    state: () => jsonResponse({ error: '未知工作区：nope' }, 500),
    open: () => jsonResponse({ ok: true, analysisBlocked: false, issues: [], documentIssues: [] }),
  })
  const source = fakeSource()
  source.next = readySnapshot({ document: null, documentError: '还没有打开文档', run: undefined, derivationFingerprint: undefined, analysisBlocked: true })
  const log = recorder()
  const opener = createWorkspaceOpener({
    source,
    fetch: impl,
    notify: log.notify,
    setStatus: log.setStatus,
    showBanner: log.showBanner,
  })
  const result = await opener.open('nope')

  assert.equal(calls.length, 1)
  assert.match(result.readError ?? '', /未知工作区/)
  assert.ok(log.messages.some((message) => /未知工作区/.test(message)))
  assert.deepEqual(source.calls, ['reset', 'reload'])
})

/* ────────────────────────── 状态文案（纯函数） ────────────────────────── */

test('状态文案：派生指纹 / 求解耗时 / 提示数 / 只能编辑 / 未打开，各有确定说法', () => {
  assert.equal(
    describeWorkbenchStatus({
      hasDocument: true,
      documentError: null,
      analysisBlocked: false,
      issues: [],
      fingerprint: 'default/v31',
      run: { elapsedMs: 70, derivedFingerprint: 'default/v31' },
    }),
    '派生 default/v31 · 已求解（结果最新，耗时 70 ms） · ⚠ 0 个提示',
  )

  assert.equal(
    describeWorkbenchStatus({
      hasDocument: true,
      documentError: null,
      analysisBlocked: true,
      issues: [],
      fingerprint: 'default/v31',
      run: undefined,
    }),
    '只能编辑 · 派生 default/v31 · 尚未求解 · ⚠ 0 个提示',
  )

  // 没有 fingerprint 字段时退回最近一次结果的派生指纹。
  assert.match(
    describeWorkbenchStatus({
      hasDocument: true,
      documentError: null,
      analysisBlocked: false,
      issues: [{ code: 'x', severity: 'warning', message: '提示' }],
      fingerprint: undefined,
      run: { elapsedMs: 2, derivedFingerprint: 'default/v26' },
    }),
    /^派生 default\/v26 · 已求解（结果最新，耗时 2 ms） · ⚠ 1 个提示$/,
  )

  // 读不到问题清单 ≠ 没有问题：显示"提示未知"，不显示"0 个提示"。
  assert.match(
    describeWorkbenchStatus({
      hasDocument: true,
      documentError: null,
      analysisBlocked: false,
      issues: undefined,
      fingerprint: 'default/v31',
      run: undefined,
    }),
    /⚠ 提示未知/,
  )

  assert.match(
    describeWorkbenchStatus({
      hasDocument: false,
      documentError: '快照尚未载入',
      analysisBlocked: true,
      issues: undefined,
      fingerprint: undefined,
      run: undefined,
    }),
    /^结构工作台：未打开文档（快照尚未载入）$/,
  )
})

test('状态文案：部分完成（有失败工况 / 缺失组合）与已求解三态可区分（B-07）', () => {
  const partial = describeWorkbenchStatus({
    hasDocument: true,
    documentError: null,
    analysisBlocked: false,
    issues: [],
    fingerprint: 'default/v31',
    run: {
      elapsedMs: 70,
      derivedFingerprint: 'default/v31',
      complete: false,
      runSummary: {
        totalCases: 3,
        solvedCases: 1,
        failedCases: 1,
        notRunCases: 1,
        skippedCombinations: 2,
        complete: false,
      },
    },
  })
  assert.match(partial, /部分完成/)
  assert.match(partial, /失败 1 个工况/)
  assert.match(partial, /未解 1 个工况/)
  assert.match(partial, /缺 2 个组合/)
  assert.doesNotMatch(partial, /已求解（结果最新/)

  // 旧结果没有 complete 字段时按"已求解"处理，不把读不到误报成不完整。
  assert.match(
    describeWorkbenchStatus({
      hasDocument: true,
      documentError: null,
      analysisBlocked: false,
      issues: [],
      fingerprint: 'default/v31',
      run: { elapsedMs: 5, derivedFingerprint: 'default/v31' },
    }),
    /已求解（结果最新/,
  )
})

test('状态读取：数据源方法抛错时不抛给调用方，approvalBlocked fail-closed', () => {
  const reading = readWorkbenchState({
    document() {
      throw new Error('还没有打开文档')
    },
    documentIssues() {
      throw new Error('服务未实现')
    },
    result() {
      throw new Error('没有结果')
    },
    get analysisBlocked() {
      throw new Error('读不到')
    },
  })
  assert.equal(reading.hasDocument, false)
  assert.equal(reading.documentError, '还没有打开文档')
  assert.equal(reading.issues, undefined, '读不到问题清单时是 undefined，不是空数组')
  assert.equal(reading.run, undefined)
  assert.equal(reading.analysisBlocked, true, '决策字段读不到时按"不能分析"')
})

/* ───────────────────────────── 问题摘要 ───────────────────────────── */

test('问题摘要：逐条列 code/message，多余折成"另有 N 条"，坏条目丢弃但不静默', () => {
  assert.equal(summarizeIssues(undefined), '')
  assert.equal(summarizeIssues([]), '')

  const text = summarizeIssues([
    { code: 'material-E-invalid', message: '材料 E 必须为正' },
    { code: 'units-unsupported', message: '单位制必须为 SI' },
    null,
    { code: 42 },
    { code: 'third', message: '第三条' },
    { code: 'fourth', message: '第四条' },
  ])
  assert.match(text, /material-E-invalid: 材料 E 必须为正/)
  assert.match(text, /units-unsupported: 单位制必须为 SI/)
  // 6 条里 2 条形状不对：能显示的是 4 条，限 3 条 → "另有 1 条"。
  // 计数只数能显示的条目，坏条目不能把"N 条"撑大。
  assert.match(text, /另有 1 条/)
  assert.doesNotMatch(text, /null|undefined/)

  // 只有 code 没有 message 也要显示，不能让条目整条消失。
  assert.equal(summarizeIssues([{ code: 'only-code' }]), 'only-code')
})

test('状态栏取舍：工作台状态优先，但"正在…"的过程提示压过它', () => {
  const workbench = '只能编辑 · 派生 default/v31 · 尚未求解 · ⚠ 1 个提示'
  // 插件的求解失败状态不能把"只能编辑"盖掉——那是用户判断"为什么算不了"的唯一线索。
  assert.equal(selectStatusText('求解失败：文档不可自洽', workbench), workbench)
  assert.equal(selectStatusText('femrs 0.1.0 · 24 ms', workbench), workbench)
  // 过程反馈例外：求解中要让用户看到"正在求解…"。
  assert.equal(selectStatusText('正在求解…', workbench), '正在求解…')
  // 没有工作台状态时退回插件状态（例如工作台还没打开过文档）。
  assert.equal(selectStatusText('femrs 0.1.0 · 24 ms', ''), 'femrs 0.1.0 · 24 ms')
  // 两边都没有内容：返回空串，调用方不要写一个空状态栏。
  assert.equal(selectStatusText(undefined, undefined), '')
  assert.equal(selectStatusText('  ', '  '), '')
})

/* ───────────── 与真实快照类型的一致性（防止两侧字段漂移） ───────────── */

test('状态读取：真实 StructSnapshot 形状能被读出文档/结果/问题/指纹', () => {
  const snapshot: StructSnapshot = {
    document: { name: '门式刚架' } as StructSnapshot['document'],
    documentError: null,
    documentIssues: [],
    // 派生 warning 与文档校验问题分开：空数组 = 派生了、没有悬空端点。
    warnings: [],
    analysisBlocked: false,
    derivationFingerprint: 'default/v31',
    derivationError: null,
    memberToElements: {},
    run: {
      solverId: 'femrs',
      inputHash: 'c28aa44e',
      dofs: 6,
      derivedFingerprint: 'default/v31',
      result: {
        cases: {},
        combinations: {},
        // P3：快照里带状态表 / 问题表（工况树与结果选择器要用）。
        statuses: {},
        problems: {},
        provenance: {
          solverId: 'femrs',
          solverVersion: '0.1.0',
          inputHash: 'c28aa44e',
          elementTypes: ['frame3d'],
          timestamp: '2026-01-01T00:00:00.000Z',
        },
      },
      elapsedMs: 70,
      ranAt: '2026-01-01T00:00:01.000Z',
    },
    resultError: null,
    stale: false,
    checkSpecs: [],
    checks: [],
    checksError: null,
  }
  // 模拟桥接数据源：与 `public/struct-workbench-bridge.js` 的只读面一致。
  const reading = readWorkbenchState({
    document: () => snapshot.document,
    result: () => snapshot.run,
    documentIssues: () => snapshot.documentIssues,
    get derivationFingerprint() {
      return snapshot.derivationFingerprint
    },
    get analysisBlocked() {
      return snapshot.analysisBlocked
    },
  })
  assert.equal(reading.hasDocument, true)
  assert.equal(reading.analysisBlocked, false)
  assert.equal(reading.fingerprint, 'default/v31')
  assert.equal(reading.issues?.length, 0)
  assert.equal(describeWorkbenchStatus(reading), '派生 default/v31 · 已求解（结果最新，耗时 70 ms） · ⚠ 0 个提示')
})


/* ────────────────────────── 状态栏语言（R2） ────────────────────────── */

test('状态栏文案：切到英文后派生/耗时/提示数/只能编辑都变英文，切回恢复', () => {
  const reading = {
    hasDocument: true,
    documentError: null,
    analysisBlocked: true,
    issues: [],
    fingerprint: 'default/v31',
    run: { elapsedMs: 70, derivedFingerprint: 'default/v31' },
  }
  setLocale('en-US')
  try {
    assert.equal(
      describeWorkbenchStatus(reading),
      'Edit only · Derived default/v31 · Solved (up to date, 70 ms) · ⚠ 0 issues',
    )
  } finally {
    setLocale('zh-CN')
  }
  assert.equal(
    describeWorkbenchStatus(reading),
    '只能编辑 · 派生 default/v31 · 已求解（结果最新，耗时 70 ms） · ⚠ 0 个提示',
  )
})

/* ───────────────────── 上次工作区恢复（重启后自动打开） ───────────────────── */

/** 内存 storage：与 localStorage 同形状（测试不碰真实浏览器存储）。 */
function memoryStorage(initial: Record<string, string> = {}) {
  const map = new Map(Object.entries(initial))
  return {
    map,
    getItem(key: string) {
      return map.has(key) ? (map.get(key) as string) : null
    },
    setItem(key: string, value: string) {
      map.set(key, value)
    },
    removeItem(key: string) {
      map.delete(key)
    },
  }
}

/** `/api/profile` 响应体形状（能力字段是"装没装结构工作台"的权威）。 */
const STRUCT_PROFILE = { profile: { id: 'struct' }, capabilities: { structAnalysis: true } }
const CAD_PROFILE = { profile: { id: 'cad-only' }, capabilities: { structAnalysis: false } }

test('上次工作区：URL 的 ?workspace= 优先于本地记录（其它 profile 也一样）', () => {
  assert.deepEqual(
    shouldAutoOpen({ urlWorkspace: 'plate', storedId: 'space-truss', profile: STRUCT_PROFILE }),
    { source: 'url', workspaceId: 'plate' },
  )
  // URL 是本次显式选择：即使页面不是结构工作台，也按它（本地记录不恢复）。
  assert.deepEqual(
    shouldAutoOpen({ urlWorkspace: 'plate', storedId: 'space-truss', profile: CAD_PROFILE }),
    { source: 'url', workspaceId: 'plate' },
  )
})

test('上次工作区：只有装配结构工作台才恢复本地记录（id / 能力两种入参都认）', () => {
  assert.deepEqual(shouldAutoOpen({ storedId: 'space-truss', profile: STRUCT_PROFILE }), {
    source: 'stored',
    workspaceId: 'space-truss',
  })
  assert.deepEqual(shouldAutoOpen({ storedId: 'space-truss', profile: 'struct' }), {
    source: 'stored',
    workspaceId: 'space-truss',
  })
  // 非结构 profile / 空记录：不恢复，交回调用方的默认（列表第一项）。
  assert.deepEqual(shouldAutoOpen({ storedId: 'space-truss', profile: CAD_PROFILE }), {
    source: 'none',
    workspaceId: null,
  })
  assert.deepEqual(shouldAutoOpen({ storedId: '   ', profile: STRUCT_PROFILE }), {
    source: 'none',
    workspaceId: null,
  })
})

test('上次工作区：record 走 localStorage 键，读/写/清都不因存储异常中断', () => {
  const storage = memoryStorage()
  assert.equal(readLastWorkspace(storage), null)
  assert.equal(rememberLastWorkspace('space-truss', storage), true)
  assert.equal(storage.map.get(LAST_WORKSPACE_STORAGE_KEY), 'space-truss')
  assert.equal(readLastWorkspace(storage), 'space-truss')
  // 覆盖旧值（"上次"永远是最新一次成功打开）。
  assert.equal(rememberLastWorkspace('plate', storage), true)
  assert.equal(readLastWorkspace(storage), 'plate')
  clearLastWorkspace(storage)
  assert.equal(readLastWorkspace(storage), null)

  // 隐私模式 / 配额满：存储调用可能抛，三件事都必须吞掉。
  const broken = {
    getItem() {
      throw new Error('storage denied')
    },
    setItem() {
      throw new Error('storage denied')
    },
    removeItem() {
      throw new Error('storage denied')
    },
  }
  assert.equal(readLastWorkspace(broken), null)
  assert.equal(rememberLastWorkspace('space-truss', broken), false)
  assert.doesNotThrow(() => clearLastWorkspace(broken))
})

test('上次工作区：记录可用 → 返回记录，并复用同一次 /api/state（探针不白读）', async () => {
  const storage = memoryStorage({ [LAST_WORKSPACE_STORAGE_KEY]: 'space-truss' })
  const calls: string[] = []
  const fetchImpl = async (input: Parameters<typeof fetch>[0]) => {
    calls.push(String(input))
    return jsonResponse({ projectDocument: { name: '大跨度网架' } })
  }
  const decision = await resolveStartupWorkspace({
    storedId: readLastWorkspace(storage),
    profile: STRUCT_PROFILE,
    workspaces: [{ id: 'portal-frame' }, { id: 'space-truss' }],
    fetch: fetchImpl as unknown as typeof fetch,
    storage,
  })
  assert.equal(decision.source, 'stored')
  assert.equal(decision.workspaceId, 'space-truss')
  assert.equal(decision.failure, null)
  assert.deepEqual(calls, ['/api/state?workspace=space-truss'])
  // 探针响应直接成为宿主 / 视口共用的首屏预取（不会第二次请求）。
  assert.deepEqual(await decision.prefetched, { projectDocument: { name: '大跨度网架' } })
  assert.equal(readLastWorkspace(storage), 'space-truss', '成功恢复不清记录')
})

test('上次工作区：工作区已不存在（400）→ 清记录、回退第一项并给出可读原因', async () => {
  const storage = memoryStorage({ [LAST_WORKSPACE_STORAGE_KEY]: 'gone-workspace' })
  const fetchImpl = async () =>
    jsonResponse({ error: '未知工作区：gone-workspace' }, 400)
  const decision = await resolveStartupWorkspace({
    storedId: readLastWorkspace(storage),
    profile: STRUCT_PROFILE,
    workspaces: [{ id: 'portal-frame' }, { id: 'space-truss' }],
    fetch: fetchImpl as unknown as typeof fetch,
    storage,
  })
  assert.equal(decision.source, 'first')
  assert.equal(decision.workspaceId, 'portal-frame')
  assert.equal(decision.prefetched, null)
  assert.deepEqual(decision.failure, {
    workspaceId: 'gone-workspace',
    reason: '未知工作区：gone-workspace',
  })
  // 关键：坏 id 不能留在 localStorage 里，否则每次启动都失败一次。
  assert.equal(readLastWorkspace(storage), null)
})

test('上次工作区：/api/state 缺 projectDocument（文档缺）→ 同样清记录并回退', async () => {
  const storage = memoryStorage({ [LAST_WORKSPACE_STORAGE_KEY]: 'broken' })
  const fetchImpl = async () => jsonResponse({ document: { name: '摘要' } })
  const decision = await resolveStartupWorkspace({
    storedId: readLastWorkspace(storage),
    profile: STRUCT_PROFILE,
    workspaces: [{ id: 'portal-frame' }],
    fetch: fetchImpl as unknown as typeof fetch,
    storage,
  })
  assert.equal(decision.source, 'first')
  assert.equal(decision.workspaceId, 'portal-frame')
  assert.equal(decision.failure?.workspaceId, 'broken')
  assert.match(decision.failure?.reason ?? '', /projectDocument/)
  assert.equal(readLastWorkspace(storage), null)
})

test('上次工作区：URL 来源不探测、不清记录（旧链接失效仍回退第一项）', async () => {
  const storage = memoryStorage({ [LAST_WORKSPACE_STORAGE_KEY]: 'space-truss' })
  let calls = 0
  const decision = await resolveStartupWorkspace({
    urlWorkspace: 'plate',
    storedId: readLastWorkspace(storage),
    profile: STRUCT_PROFILE,
    workspaces: [{ id: 'portal-frame' }, { id: 'plate' }],
    fetch: (async () => {
      calls += 1
      throw new Error('URL 来源不该发探针请求')
    }) as unknown as typeof fetch,
    storage,
  })
  assert.equal(calls, 0)
  assert.equal(decision.source, 'url')
  assert.equal(decision.workspaceId, 'plate')
  assert.equal(decision.failure, null)
  assert.equal(readLastWorkspace(storage), 'space-truss', 'URL 打开不影响本地记录')

  // 旧链接里的失效 id：仍按现有行为回退列表第一项。
  const stale = await resolveStartupWorkspace({
    urlWorkspace: 'removed',
    storedId: null,
    profile: STRUCT_PROFILE,
    workspaces: [{ id: 'portal-frame' }],
    storage,
  })
  assert.equal(stale.source, 'url')
  assert.equal(stale.workspaceId, 'portal-frame')
})

test('上次工作区：非结构 profile 不探测、不清记录', async () => {
  const storage = memoryStorage({ [LAST_WORKSPACE_STORAGE_KEY]: 'space-truss' })
  let calls = 0
  const decision = await resolveStartupWorkspace({
    storedId: readLastWorkspace(storage),
    profile: CAD_PROFILE,
    workspaces: [{ id: 'some-cad-project' }],
    fetch: (async () => {
      calls += 1
      throw new Error('非结构 profile 不该发探针请求')
    }) as unknown as typeof fetch,
    storage,
  })
  assert.equal(calls, 0)
  assert.equal(decision.source, 'first')
  assert.equal(decision.workspaceId, 'some-cad-project')
  assert.equal(decision.failure, null)
  assert.equal(readLastWorkspace(storage), 'space-truss')
})

test('上次工作区：没有任何来源时保持现有默认（列表第一项），不写记录', async () => {
  const storage = memoryStorage()
  const decision = await resolveStartupWorkspace({
    storedId: readLastWorkspace(storage),
    profile: STRUCT_PROFILE,
    workspaces: [{ id: 'portal-frame' }, { id: 'space-truss' }],
    storage,
  })
  assert.equal(decision.source, 'first')
  assert.equal(decision.workspaceId, 'portal-frame')
  assert.equal(decision.prefetched, null)
  assert.equal(decision.failure, null)
  assert.equal(readLastWorkspace(storage), null)
})

test('工作区打开文案：英文 locale 下错误/问题摘要/进行中识别都走英文', async () => {
  setLocale('en-US')
  try {
    assert.equal(
      readWorkbenchState(undefined).documentError,
      'The host provided no struct workbench data source',
    )
    const badState = projectDocumentOfState(null)
    assert.ok('error' in badState)
    assert.match(badState.error, /The response from \/api\/state is not a JSON object/u)
    const issues = summarizeIssues(
      [
        { code: 'first', message: 'one' },
        { code: 'second', message: 'two' },
        { code: 'third', message: 'three' },
        { code: 'fourth', message: 'four' },
      ],
      3,
    )
    assert.match(issues, /first: one; second: two; third: three; 1 more/u)
    assert.equal(
      selectStatusText('Solving…', 'Edit only · Derived default/v31'),
      'Solving…',
      '英文的进行时提示也必须压过工作台状态',
    )
  } finally {
    setLocale('zh-CN')
  }
  const badStateZh = projectDocumentOfState(null)
  assert.ok('error' in badStateZh)
  assert.match(badStateZh.error, /的响应不是 JSON 对象/u)
  assert.match(
    summarizeIssues(
      [
        { code: 'a' },
        { code: 'b' },
        { code: 'c' },
        { code: 'd' },
      ],
      3,
    ),
    /另有 1 条/u,
  )
})
