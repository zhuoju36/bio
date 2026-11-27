/**
 * 客户端接线测试：**把宿主侧快照/事件真正喂给浏览器客户端的纯函数**。
 *
 * 之前客户端插件有 85 例自己的测试，但它们用的是手工夹具——没有证明
 * "宿主拍出来的快照"与"浏览器客户端期望的形状"是同一份数据。这里补的就是
 * 最后一米：
 *
 * ```
 * 真实工作台（femrs）→ buildStructSnapshot → 宿主适配器 → store.connect
 *                                                       → results.renderResults
 * ```
 *
 * 以及事件路径：SSE 事件到达 → 适配器先重读快照 → store.applyEvent 重画。
 * 所有断言都落在**用户看到的文字**上（平动位移的 mm 值、过期提示、三态判据），
 * 而不是"函数被调用了"。
 */

import assert from 'node:assert/strict'
import { test } from 'node:test'

import { buildResults, renderResults } from '@zhuoju36/bio-plugin-struct-workbench/client/results.js'
import { createWorkbenchStore, STRUCT_EVENTS } from '@zhuoju36/bio-plugin-struct-workbench/client/store.js'

import { STRUCT_EVENT_NAMES, createStructWorkbenchSource } from '../public/struct-workbench-bridge.js'
import { buildStructSnapshot } from './struct-snapshot.ts'
import type { StructSnapshot } from './struct-snapshot.ts'
import {
  FEMRS_PATH,
  FEMRS_SKIP,
  createTestWorkbench,
  fakeAnalysisService,
  portalFrameDocument,
  sampleCheckResult,
  sampleCheckSpec,
  sampleRun,
} from './struct-wiring-test-helpers.ts'

/* ────────────────────────────── 断言工具 ────────────────────────────── */

/** 把 vnode 里的可见文字递归拼起来（与客户端测试的 `vnodeText` 同规则）。 */
function vnodeText(node: unknown): string {
  if (node === null || node === undefined || node === false || node === '') return ''
  if (typeof node === 'string' || typeof node === 'number') return String(node)
  if (typeof node !== 'object') return ''
  const record = node as { text?: unknown; children?: readonly unknown[] }
  if (record.text !== undefined) return String(record.text)
  return (record.children ?? []).map(vnodeText).join(' ')
}

/** 轮转一次事件循环：让适配器的"读快照 → 通知"队列跑完。 */
function flush(): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, 0))
}

/** 适配器传给传输层的事件处理器（与 `public/struct-workbench-bridge.js` 的 JSDoc 对齐）。 */
interface BridgeHandlers {
  onEvent: (event: string, payload: object) => void
}

/**
 * 客户端 store 的公开状态形状。
 *
 * `store.js` 是浏览器模块、没有 `.d.ts`；`allowJs` 推断会把 `document: null` 收窄成
 * 字面量 `null`（赋值发生在函数里，控制流分析看不到），于是 `document?.name` 被判
 * 成 `never`。这里按 `store.js` 文件头的契约声明只读形状——断言依据是客户端
 * 自己的 85 例测试已经钉住了这些字段。
 */
interface WorkbenchView {
  readonly connected: boolean
  readonly document: { readonly name?: string } | null
  readonly documentError: string | null
  readonly run: unknown
  readonly stale: boolean
  readonly checks: readonly unknown[] | undefined
  readonly checkSpecs: readonly unknown[] | undefined
  readonly checksError: string | null
  readonly invalidated: readonly string[]
  readonly lastEvent: string | null
}

/** 一个最小的数据源：把快照读成客户端期望的只读方法。 */
function snapshotSource(getSnapshot: () => StructSnapshot) {
  return {
    document() {
      const snapshot = getSnapshot()
      if (snapshot.document === null) {
        throw new Error(snapshot.documentError ?? '尚未打开项目文档。')
      }
      return snapshot.document
    },
    result: () => getSnapshot().run,
    get stale() {
      return getSnapshot().stale === true
    },
    checkSpecs: () => getSnapshot().checkSpecs ?? [],
    runChecks() {
      const snapshot = getSnapshot()
      if (typeof snapshot.checksError === 'string' && snapshot.checksError.length > 0) {
        throw new Error(snapshot.checksError)
      }
      return snapshot.checks
    },
    on() {
      return () => {}
    },
  }
}

/** `buildStructSnapshot` 的返回值本身就是快照；这个包装只用于覆盖若干字段。 */
function snapshotWith(overrides: Partial<StructSnapshot>): StructSnapshot {
  const base = buildStructSnapshot(
    fakeAnalysisService({
      document: () => portalFrameDocument(),
      result: () => sampleRun(),
      stale: false,
      checkSpecs: () => [sampleCheckSpec()],
      runChecks: () => [sampleCheckResult()],
    }),
  )
  return { ...base, ...overrides }
}

/* ─────────────────────── 真机快照 → store → 结果面板 ─────────────────────── */

test('客户端接线：真机门式刚架快照经 store 渲染出平动位移与三个工况', { skip: FEMRS_SKIP }, async (t) => {
  const modulePath = FEMRS_PATH
  if (modulePath === undefined) {
    t.skip('未找到 femrs 产物')
    return
  }

  const workbench = createTestWorkbench(modulePath)
  workbench.open(portalFrameDocument())
  await workbench.run()
  const snapshot = buildStructSnapshot(workbench)

  const source = snapshotSource(() => snapshot)
  const store = createWorkbenchStore()
  // 断言依据：`store.js` 是浏览器模块（无 .d.ts），allowJs 会把 `document: null`
  // 推断成字面量 null；这里按文件头契约声明只读形状。
  const state = store.state as WorkbenchView
  const dispose = store.connect(source)
  try {
    assert.equal(state.stale, false)
    assert.equal(state.document?.name, '门式刚架')

    const view = buildResults(state)
    assert.equal(view.state, 'ready')
    assert.equal(view.run?.dofs, 6)
    assert.deepEqual(
      view.cases.map((item) => item.name),
      ['恒载', '风载', '基本组合'],
    )

    const dead = view.cases.find((item) => item.name === '恒载')
    assert.ok(dead !== undefined)
    // 恒载平动极值 = 1.0743182448e-3 m → 1.07432 mm；分量下标 14、dofs=6
    // → 结点 3 · uZ（14 % 6 = 2 → uZ；floor(14 / 6) + 1 = 3）。界面按
    // 「结点 · 分量」显示（审计条目 ⑦），不再暴露扁平数组下标。
    // Timoshenko 时代值（Euler–Bernoulli 时代是 1.0152457325e-3 m → 1.01525 mm）：
    // 内核默认含剪切变形，位移大 5.82%；反力不变（见 assembly.test.ts 基准注释）。
    assert.equal(dead.displacement.translation, '1.07432 mm（结点 3 · uZ）')
    assert.notEqual(dead.displacement.rotation, undefined, 'dofs=6 时应同时给出转动极值')

    const text = vnodeText(renderResults(state))
    assert.match(text, /平动最大值/)
    assert.match(text, /1\.07432 mm/)
    assert.match(text, /工况「恒载」/)
    assert.match(text, /规范验算/)
    // 演示 profile 没装规范插件：如实说"未配置"，绝不说"通过"。
    assert.match(text, /未配置规范验算/)
    assert.doesNotMatch(text, /结果已过期/)
  } finally {
    dispose()
  }
})

/* ─────────────────────── 过期事件 → 不渲染数字 ─────────────────────── */

test('客户端接线：document-changed 后数据源过期 → 结果面板不显示任何旧数字', () => {
  let current = snapshotWith({})
  const store = createWorkbenchStore()
  // 断言依据：`store.js` 是浏览器模块（无 .d.ts），allowJs 会把 `document: null`
  // 推断成字面量 null；这里按文件头契约声明只读形状。
  const state = store.state as WorkbenchView
  const dispose = store.connect(snapshotSource(() => current))
  try {
    assert.match(vnodeText(renderResults(state)), /0\.075 mm/)

    current = {
      ...current,
      run: undefined,
      stale: true,
      checks: undefined,
      resultError: '结果已过期：当前文档派生出的 inputHash 与最近一次求解不一致，界面不显示旧数值。',
    }
    store.applyEvent(STRUCT_EVENTS.documentChanged, { invalidated: ['result'] })

    assert.equal(state.stale, true)
    assert.equal(state.run, undefined)
    const text = vnodeText(renderResults(state))
    assert.match(text, /结果已过期/)
    // 一个数字都不能留：平动 mm、转动 rad、反力 kN 全部消失。
    assert.doesNotMatch(text, /0\.075 mm/)
    assert.doesNotMatch(text, /\d+(\.\d+)? mm/)
    assert.doesNotMatch(text, /\d+(\.\d+)? rad/)
    assert.doesNotMatch(text, /\d+(\.\d+)? kN/)
  } finally {
    dispose()
  }
})

/* ─────────────────── 桥：SSE 事件先刷新快照、再重画 ─────────────────── */

test('桥：事件到达时先重读快照再通知，面板拿到的是新结果而不是旧值', async () => {
  const fresh = snapshotWith({})
  const stale = snapshotWith({
    run: undefined,
    stale: true,
    checks: undefined,
    resultError: '结果已过期：当前文档派生出的 inputHash 与最近一次求解不一致，界面不显示旧数值。',
  })

  let current: StructSnapshot = fresh
  // 用对象持住传输层回调：`let` 变量在闭包里被赋值时，TS 的控制流分析
  // 会坚持它是初始值 null，`assert.ok(x !== null)` 反而把它收窄成 never。
  const channel: { handlers: BridgeHandlers | null } = { handlers: null }
  const source = createStructWorkbenchSource({
    load: async () => current,
    subscribe: (incoming: BridgeHandlers) => {
      channel.handlers = incoming
      return () => {
        channel.handlers = null
      }
    },
  })

  await source.ready()
  const store = createWorkbenchStore()
  // 断言依据：`store.js` 是浏览器模块（无 .d.ts），allowJs 会把 `document: null`
  // 推断成字面量 null；这里按文件头契约声明只读形状。
  const state = store.state as WorkbenchView
  const dispose = store.connect(source)
  try {
    assert.match(vnodeText(renderResults(state)), /0\.075 mm/)

    // 文档改了：适配器收到事件后应**先**读新快照，再通知 store。
    current = stale
    assert.ok(channel.handlers !== null)
    channel.handlers.onEvent(STRUCT_EVENT_NAMES.documentChanged, { invalidated: ['result'] })
    await flush()

    assert.equal(state.stale, true)
    assert.match(vnodeText(renderResults(state)), /结果已过期/)
    assert.doesNotMatch(vnodeText(renderResults(state)), /0\.075 mm/)

    // 重算完成：result-changed 后重新出现数字（stale 复位）。
    current = fresh
    assert.ok(channel.handlers !== null)
    channel.handlers.onEvent(STRUCT_EVENT_NAMES.resultChanged, { inputHash: '0123abcd' })
    await flush()

    assert.equal(state.stale, false)
    assert.match(vnodeText(renderResults(state)), /0\.075 mm/)
  } finally {
    dispose()
    source.dispose()
  }
})

/* ─────────────────── 桥：读失败不伪造空模型 ─────────────────── */

test('桥：首屏快照读取失败时给出可操作原因，store 显示错误而不是空模型', async () => {
  const source = createStructWorkbenchSource({
    load: async () => {
      throw new Error('HTTP 503：当前 profile 没有装配结构工作台')
    },
    subscribe: () => () => {},
  })

  await assert.rejects(source.ready(), /HTTP 503/)
  assert.throws(() => source.document(), /读取结构工作台快照失败.*HTTP 503/)

  const store = createWorkbenchStore()
  // 断言依据：`store.js` 是浏览器模块（无 .d.ts），allowJs 会把 `document: null`
  // 推断成字面量 null；这里按文件头契约声明只读形状。
  const state = store.state as WorkbenchView
  const dispose = store.connect(source)
  try {
    assert.equal(state.document, null)
    assert.match(state.documentError ?? '', /HTTP 503/)
    // 不伪造数据：没有结果、也不编造"通过"。
    assert.equal(state.run, undefined)
    assert.equal(state.checks, undefined)
  } finally {
    dispose()
    source.dispose()
  }
})

/* ─────────────────── 桥：三态判据文案 ─────────────────── */

test('桥：快照里的 checks/checkSpecs 接到 store，三种 verdict 文案正确', async () => {
  const passing = snapshotWith({
    checkSpecs: [
      {
        id: 'gb50011-2010.5.5.1',
        label: '多高层层间位移角限值',
        code: 'GB 50011-2010',
        codeVersion: '2016 修订版',
        requiresMetrics: ['story-drift'],
      },
      {
        id: 'gb50011-2010.6.1.1',
        label: '构造要求',
        code: 'GB 50011-2010',
        codeVersion: '2016 修订版',
        requiresMetrics: [],
      },
    ],
    checks: [
      sampleCheckResult(),
      {
        checkId: 'gb50011-2010.6.1.1',
        verdict: 'skipped',
        criterion: '构造要求（示例）',
        skipReason: '缺少指标 story-drift：请装配多高层特化插件。',
        inputs: {},
        codeVersion: '2016 修订版',
      },
    ],
  })

  const passingSource = createStructWorkbenchSource({ load: async () => passing })
  await passingSource.ready()
  const passingStore = createWorkbenchStore()
  const disposePassing = passingStore.connect(passingSource)
  try {
    const text = vnodeText(renderResults(passingStore.state))
    assert.match(text, /通过：2 项判据中 1 项通过、1 项跳过（跳过不等于通过）。/)
    assert.match(text, /结论：通过/)
    assert.match(text, /结论：跳过/)
    assert.match(text, /跳过原因：缺少指标 story-drift/)
  } finally {
    disposePassing()
    passingSource.dispose()
  }

  // 全部跳过：`none` 绝不能渲染成"通过"。
  const skippedOnly = snapshotWith({
    checkSpecs: [
      {
        id: 'gb50011-2010.6.1.1',
        label: '构造要求',
        code: 'GB 50011-2010',
        codeVersion: '2016 修订版',
        requiresMetrics: [],
      },
    ],
    checks: [
      {
        checkId: 'gb50011-2010.6.1.1',
        verdict: 'skipped',
        criterion: '构造要求（示例）',
        skipReason: '缺少楼层分组数据。',
        inputs: {},
        codeVersion: '2016 修订版',
      },
    ],
  })
  const skippedSource = createStructWorkbenchSource({ load: async () => skippedOnly })
  await skippedSource.ready()
  const skippedStore = createWorkbenchStore()
  const disposeSkipped = skippedStore.connect(skippedSource)
  try {
    const text = vnodeText(renderResults(skippedStore.state))
    assert.match(text, /全部跳过——无法判断，不等于通过/)
    assert.doesNotMatch(text, /通过：/)
  } finally {
    disposeSkipped()
    skippedSource.dispose()
  }
})

/* ─────────────── 宿主主动刷新：reset() 清空、reload() 重读 ─────────────── */

test('桥：reset() 先清空、reload() 再装新快照，面板不会停留在上一份文档', async () => {
  let current = snapshotWith({})
  const source = createStructWorkbenchSource({ load: async () => current })
  await source.ready()
  const store = createWorkbenchStore()
  // 断言依据：`store.js` 是浏览器模块（无 .d.ts），allowJs 把 `document: null`
  // 推断成字面量 null；这里按文件头契约声明只读形状。
  const state = store.state as WorkbenchView
  const dispose = store.connect(source)
  try {
    assert.equal(state.document?.name, '门式刚架')
    assert.equal(source.derivationFingerprint, 'default/v29', '快照应带派生指纹（状态栏要它）')

    // 宿主切换工作区：先 reset()。面板应立即看不到旧文档，而不是继续画旧树。
    source.reset()
    // 先读进局部变量再断言：`assert.equal(x, null)` / `assert.ok(x === null)`
    // 的类型签名会把 `state.document` 收窄成字面量 null，后面的
    // `state.document?.name` 就成 never。
    const cleared = state.document
    assert.ok(cleared === null)
    assert.match(state.documentError ?? '', /尚未载入/)

    // 新工作区已打开：reload() 之后面板拿到新文档。
    current = snapshotWith({
      document: { ...portalFrameDocument(), name: '悬臂梁' },
      run: undefined,
      stale: false,
      checks: undefined,
      resultError: null,
      derivationFingerprint: 'default/v26',
    })
    await source.reload()
    assert.equal(state.document?.name, '悬臂梁')
    assert.equal(state.documentError, null)
    assert.equal(source.derivationFingerprint, 'default/v26')
    assert.match(vnodeText(renderResults(state)), /尚未求解/)
  } finally {
    dispose()
    source.dispose()
  }
})

test('桥：reload() 读取失败时通知面板"读不到"，不保留旧数字', async () => {
  let current = snapshotWith({})
  let fail = false
  const source = createStructWorkbenchSource({
    load: async () => {
      if (fail) throw new Error('HTTP 503：结构工作台未装配')
      return current
    },
  })
  await source.ready()
  const store = createWorkbenchStore()
  // 断言依据：`store.js` 是浏览器模块（无 .d.ts），参照上面的只读形状。
  const state = store.state as WorkbenchView
  const dispose = store.connect(source)
  try {
    assert.match(vnodeText(renderResults(state)), /0\.075 mm/)

    fail = true
    await source.reload()
    assert.equal(state.document, null)
    assert.match(state.documentError ?? '', /HTTP 503/)
    // 旧数字不能留：结果面板显示"读不到/尚未求解"，不能继续显示 0.075 mm。
    assert.doesNotMatch(vnodeText(renderResults(state)), /0\.075 mm/)
  } finally {
    dispose()
    source.dispose()
  }
})

test('桥：事件载荷原样交给 store.applyEvent（invalidated 面不会被吞掉）', async () => {
  const snapshot = snapshotWith({})
  const channel: { handlers: BridgeHandlers | null } = { handlers: null }
  const source = createStructWorkbenchSource({
    load: async () => snapshot,
    subscribe: (incoming: BridgeHandlers) => {
      channel.handlers = incoming
      return () => {}
    },
  })
  await source.ready()
  const store = createWorkbenchStore()
  // 断言依据：`store.js` 是浏览器模块（无 .d.ts），allowJs 会把 `document: null`
  // 推断成字面量 null；这里按文件头契约声明只读形状。
  const state = store.state as WorkbenchView
  const dispose = store.connect(source)
  try {
    assert.ok(channel.handlers !== null)
    channel.handlers.onEvent(STRUCT_EVENT_NAMES.documentChanged, {
      invalidated: ['member:44', 'result'],
    })
    await flush()
    assert.deepEqual([...state.invalidated], ['member:44', 'result'])
    assert.equal(state.lastEvent, 'struct/document-changed')
  } finally {
    dispose()
    source.dispose()
  }
})
