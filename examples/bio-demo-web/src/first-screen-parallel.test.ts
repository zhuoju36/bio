/**
 * 首屏**并行加载**的接线测试：宿主打开工作台 vs 视口只读几何。
 *
 * 用户裁决（2026-11-25）：
 *
 *  1. 打开工作区**不自动求解**——首屏没有任何 `POST /api/solve`；
 *  2. 默认结果视图是**原始模型**（`none`），不是变形；
 *  3. 画布的 `/api/state` 与宿主 open **并行**：几何到达即画，树（工作台快照）
 *     随后就绪，两者互不阻塞；
 *  4. 打开成功后 `onWorkbenchOpened` 通知视口重读**同一份**文档快照，收敛
 *     并行期间可能读到的空快照；重复打开同一工作区被抑制；
 *  5. 宿主与视口共用**同一个** `/api/state` 预取：整页只发一次几何请求。
 *
 * 不测 DOM / 不启浏览器：`fetch`、数据源、通知全部注入，和
 * `document-replaced-event.test.ts` 同一套假 `window` 手法。
 */

import assert from 'node:assert/strict'
import { test } from 'node:test'

/* ───────────────────── 在 import store.js 之前装假 window ───────────────────── */

type Handler = (event: { type: string; detail?: unknown }) => void
const listeners = new Map<string, Set<Handler>>()

const fakeWindow = {
  addEventListener(type: string, handler: Handler) {
    let set = listeners.get(type)
    if (set === undefined) {
      set = new Set()
      listeners.set(type, set)
    }
    set.add(handler)
  },
  removeEventListener(type: string, handler: Handler) {
    listeners.get(type)?.delete(handler)
  },
  dispatchEvent(event: { type: string; detail?: unknown }) {
    for (const handler of [...(listeners.get(event.type) ?? [])]) handler(event)
    return true
  },
}

;(globalThis as { window?: unknown }).window = fakeWindow
;(globalThis as { CustomEvent?: unknown }).CustomEvent = class {
  type: string
  detail: unknown
  constructor(type: string, init?: { detail?: unknown }) {
    this.type = type
    this.detail = init?.detail
  }
}

/* ───────────────────────────── 依赖 import ───────────────────────────── */

const { createWorkspaceOpener } = await import('../public/struct-workspace-open.js')
const { store, installResultNotice } = await import(
  '@building-in-one/bio-plugin-struct/client/store.js'
)

interface StructStoreView {
  workspaceId: string | null
  geometry: { readonly workspace?: { readonly id?: string } } | null
  document: unknown
  resultView: string
  openWorkspace(workspaceId: string, options?: { geometry?: Promise<unknown> }): Promise<void>
}

const view = store as unknown as StructStoreView

/** 假数据源：只提供 opener 会读的字段；reload 记录调用，不发网络。 */
function createSource() {
  let document: unknown = null
  return {
    reset() {
      document = null
    },
    reload() {
      document = { guid: 'g', name: '工程' }
      return Promise.resolve()
    },
    document() {
      if (document === null) throw new Error('尚未打开')
      return document
    },
    documentIssues() {
      return []
    },
    warnings() {
      return []
    },
    get analysisBlocked() {
      return false
    },
  }
}

interface Counters {
  state: number
  open: number
  structState: number
  solve: number
}

/** 只有 `POST /api/struct/open` 被闸住：几何请求必须能先完成。 */
function installFetch(counters: Counters): {
  releaseOpen: () => void
  openGate: Promise<void>
} {
  let releaseOpen = () => {}
  const openGate = new Promise<void>((resolve) => {
    releaseOpen = resolve
  })
  const fakeFetch = async (input: unknown, init?: { method?: string }): Promise<unknown> => {
    const url = String(input)
    if (url.startsWith('/api/state')) {
      counters.state += 1
      return jsonResponse({
        workspace: { id: 'portal-frame', name: '门式刚架', description: '' },
        origin: 'workbench',
        document: { formatVersion: 3, name: '工程', guid: 'g' },
        projectDocument: { members: [{ id: 1 }] },
        nodes: [{ id: 1, coords: [0, 0, 0] }],
        members: [{ id: 1 }],
        restraints: [],
        loadCases: [],
        combinations: [],
      })
    }
    if (url === '/api/struct/open') {
      counters.open += 1
      await openGate
      return jsonResponse({ ok: true, analysisBlocked: false, documentIssues: [] })
    }
    if (url === '/api/struct/state') {
      counters.structState += 1
      return jsonResponse({ document: { guid: 'g', name: '工程' }, warnings: [] })
    }
    if (url === '/api/solve') {
      counters.solve += 1
      return jsonResponse({ cases: [] })
    }
    throw new Error(`未预期的请求：${url} ${init?.method ?? 'GET'}`)
  }
  ;(globalThis as { fetch?: unknown }).fetch = fakeFetch
  return { releaseOpen, openGate }
}

function jsonResponse(payload: unknown, status = 200) {
  return {
    ok: status >= 200 && status < 300,
    status,
    json: async () => payload,
  }
}

/** 让事件监听器里的异步 refreshDocument 跑完。 */
async function flush(times = 6): Promise<void> {
  for (let index = 0; index < times; index += 1) {
    await new Promise((resolve) => setTimeout(resolve, 0))
  }
}

/* ─────────────────────────────── 用例 ─────────────────────────────── */

test('首屏并行：画布几何先于宿主 open 完成；全程不自动求解、默认原始模型', async () => {
  installResultNotice(() => {})
  const counters: Counters = { state: 0, open: 0, structState: 0, solve: 0 }
  const { releaseOpen } = installFetch(counters)

  let hostOpenSettled = false
  const source = createSource()

  // app.js 的首屏预取：与宿主 open **同一拍**发出同一个 /api/state。
  const prefetched = fetch('/api/state?workspace=portal-frame').then((response) =>
    response.json(),
  )
  const opener = createWorkspaceOpener({
    source,
    notify: () => {},
    setStatus: () => {},
    // 与 app.js 相同：宿主读 projectDocument 复用同一个预取，不再发第二次。
    prefetchedState: (workspaceId) => (workspaceId === 'portal-frame' ? prefetched : null),
    // 与 app.js 相同：文档交给工作台后通知视口重读快照。
    onWorkbenchOpened: () => {
      fakeWindow.dispatchEvent({ type: 'bio:struct-workbench-opened' })
    },
  })

  const hostOpening = opener.open('portal-frame').then((result) => {
    hostOpenSettled = true
    return result
  })
  // 视口（插件首屏）复用预取，只读几何：不等宿主 open，也不重复发请求。
  const geometry = view.openWorkspace('portal-frame', { geometry: prefetched })
  // 第二次同一工作区（模拟首屏 selectWorkspace 触发的重复处理器）应被抑制。
  const duplicate = view.openWorkspace('portal-frame')

  await Promise.all([geometry, duplicate])

  assert.equal(hostOpenSettled, false, '画布几何已到达时宿主 open 仍在等待 POST /api/struct/open')
  assert.equal(counters.open, 1, 'POST /api/struct/open 只发了一次')
  assert.equal(view.workspaceId, 'portal-frame')
  assert.ok(view.geometry !== null, '几何到达后立即可画（不依赖树快照）')
  assert.equal(view.resultView, 'none', '默认结果视图 = 原始模型')
  assert.equal(counters.solve, 0, '首屏不得自动求解')

  // 放行宿主 open：树快照重读 + 视口重读文档。
  releaseOpen()
  const hostResult = await hostOpening
  await flush()

  assert.equal(hostOpenSettled, true)
  assert.equal(hostResult?.opened, true)
  assert.equal(counters.solve, 0, '宿主打开文档也不触发求解')
  assert.equal(
    counters.state,
    1,
    '整页只有一次 /api/state 请求：宿主读 projectDocument 与视口画几何共用同一个预取',
  )
  assert.ok(view.document !== null, 'onWorkbenchOpened 后视口拿到与树同一份文档')
  assert.equal(view.resultView, 'none')
})
