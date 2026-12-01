/**
 * 事件驱动的视口刷新：`bio:document-replaced` → 重拉 `/api/state`（不求解）。
 *
 * 缺陷背景：生成 105 构件后，左树/右栏/底栏都换成了新模型，中间 3D 画布还是
 * 旧的门式刚架——因为视口几何来自 `/api/state`，而它当时读的是夹具。服务端修好
 * 之后，还差最后一米：**生成成功后要有人告诉视口"文档整份换了"**。
 *
 * 这里锁三件事：
 *
 *  1. 收到事件 → `openWorkspace(当前工作区, { force: true })`：重拉几何，画布与
 *     面板读到同一份文档；
 *  2. **不自动求解**（用户裁决）：文档替换后结果由用户在「分析」页显式求解；
 *  3. **事件驱动、不是轮询**：没有事件时一次请求都不发；一条事件恰好一轮刷新。
 *
 * 用假 `window` + 假 `fetch`：这是浏览器模块的接线测试，不需要真浏览器。
 */

import assert from 'node:assert/strict'
import { test } from 'node:test'

/* ───────────────────── 在 import store.js 之前装假 window ───────────────────── */

const listeners = new Map<string, Set<(event: { type: string; detail?: unknown }) => void>>()

/** 最小 `window`：只有 `addEventListener` / `dispatchEvent`（store.js 只用这两个）。 */
const fakeWindow = {
  addEventListener(type: string, handler: (event: { type: string; detail?: unknown }) => void) {
    let set = listeners.get(type)
    if (set === undefined) {
      set = new Set()
      listeners.set(type, set)
    }
    set.add(handler)
  },
  removeEventListener(type: string, handler: (event: { type: string; detail?: unknown }) => void) {
    listeners.get(type)?.delete(handler)
  },
  dispatchEvent(event: { type: string; detail?: unknown }) {
    for (const handler of [...(listeners.get(event.type) ?? [])]) handler(event)
    return true
  },
}

// store.js 在模块加载时判断 `typeof window !== 'undefined'` 才挂监听，
// 所以必须先装 window、再 import（这正是浏览器里的加载顺序）。
;(globalThis as { window?: unknown }).window = fakeWindow

/**
 * 测试侧形状：`store.js` 是浏览器模块（没有 `.d.ts`，`checkJs` 关闭），
 * `geometry` / `workspaceId` 在方法里被重新赋值，推断却把它们钉成初始的 `null`
 * 字面量。按 `store.js` 文件头与使用方声明的契约写一份只读形状——断言依据是
 * 这些字段在浏览器里真实存在，不是把未知运行时值硬说成某个类型。
 */
interface StructStoreView {
  workspaceId: string | null
  geometry: { readonly members: readonly unknown[] } | null
  documentOrigin: string | null
  openWorkspace(workspaceId: string): Promise<void>
}

const storeModule = await import('@building-in-one/bio-plugin-struct/client/store.js')
const store = storeModule.store as unknown as StructStoreView
const reloadAfterDocumentReplaced = storeModule.reloadAfterDocumentReplaced as () => Promise<boolean>

/* ────────────────────────────── 假服务端 ────────────────────────────── */

interface Counters {
  state: number
  solve: number
  structState: number
}

/**
 * 假 `fetch`：`/api/state` 的构件数由 `members` 控制（模拟生成前/后两份文档），
 * `/api/solve` 只回最小可消费结构（视口要读 cases/provenance/dofs）。
 */
function installFetch(counters: Counters, members: () => number): void {
  const fakeFetch = async (input: unknown): Promise<unknown> => {
    const url = String(input)
    if (url.startsWith('/api/state')) {
      counters.state += 1
      const count = members()
      return {
        ok: true,
        status: 200,
        json: async () => ({
          workspace: { id: 'portal-frame', name: '门式刚架', description: '' },
          origin: 'workbench',
          document: { formatVersion: 3, name: '新工程', guid: 'g' },
          projectDocument: { members: Array.from({ length: count }, (_, index) => ({ id: index + 1 })) },
          dofs: 6,
          nodes: [],
          members: Array.from({ length: count }, (_, index) => ({ id: index + 1 })),
          restraints: [],
          loadCases: [],
          combinations: [],
        }),
      }
    }
    if (url === '/api/solve') {
      counters.solve += 1
      return {
        ok: true,
        status: 200,
        json: async () => ({
          workspaceId: 'portal-frame',
          origin: 'workbench',
          dofs: 6,
          nodes: [],
          cases: [],
          provenance: { solverId: 'stub', solverVersion: '0', inputHash: 'h' },
          elapsedMs: 1,
        }),
      }
    }
    if (url === '/api/struct/state') {
      counters.structState += 1
      return { ok: true, status: 200, json: async () => ({ document: null, documentError: '未打开' }) }
    }
    throw new Error(`未预期的请求：${url}`)
  }
  // 断言说明：假 fetch 只实现 store 用到的 `ok` / `status` / `json`，
  // 完整 Response（headers/body/流）与这层接线无关。
  ;(globalThis as { fetch?: unknown }).fetch = fakeFetch as unknown as typeof fetch
}

/** 等异步监听器跑完（openWorkspace = state + struct/state 两个 await）。 */
async function flush(times = 4): Promise<void> {
  for (let index = 0; index < times; index += 1) {
    await new Promise((resolve) => setTimeout(resolve, 0))
  }
}

/* ─────────────────────────────── 用例 ─────────────────────────────── */

test('bio:document-replaced：重拉 /api/state（画布换到新文档），不自动求解', async () => {
  let count = 4
  const counters: Counters = { state: 0, solve: 0, structState: 0 }
  installFetch(counters, () => count)

  // 首屏：4 根构件的门式刚架。打开工作区只读几何 + 文档，不求解。
  await store.openWorkspace('portal-frame')
  assert.equal(store.geometry?.members.length, 4)
  await flush()
  const afterOpen = { ...counters }
  assert.ok(counters.state >= 1, '首屏要读一次几何')
  assert.equal(counters.solve, 0, '打开工作区不自动求解（用户裁决）')

  // 工作台侧生成完成 → 桥接层广播；视口应以**一次**刷新读到 105 构件。
  count = 105
  fakeWindow.dispatchEvent({ type: 'bio:document-replaced', detail: { origin: 'workbench' } })
  await flush()

  assert.equal(store.geometry?.members.length, 105, '画布几何必须换成新模型')
  assert.equal(store.documentOrigin, 'workbench', '来源字段随几何一起更新')
  assert.equal(counters.state - afterOpen.state, 1, '一条事件恰好重拉一次 /api/state')
  assert.equal(counters.solve - afterOpen.solve, 0, '文档替换也不自动求解：结果由用户显式点「求解」')

  // 没有新事件就没有请求：这是事件驱动，不是轮询。
  const idle = { ...counters }
  await flush(6)
  assert.deepEqual(counters, idle, '没有事件时不应再发任何请求')
})

test('bio:document-replaced：工作区已被切走时不再把视口拉回旧工作区', async () => {
  const counters: Counters = { state: 0, solve: 0, structState: 0 }
  installFetch(counters, () => 32)
  store.workspaceId = 'plate'
  const before = { ...counters }

  // 事件在排队期间用户切到了别的工作区：重载应放弃，而不是把视口拉回旧模型。
  const reloaded = reloadAfterDocumentReplaced()
  store.workspaceId = 'cantilever'
  assert.equal(await reloaded, false)
  assert.deepEqual(counters, before, '不该为一个已经过时的工作区发请求')
})
