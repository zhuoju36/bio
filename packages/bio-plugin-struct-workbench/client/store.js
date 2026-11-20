/**
 * 工作台客户端的共享视图状态。
 *
 * 四个面板不互相引用，只订阅这里；与后端联邦架构同构：
 * **共享的是数据与事件，不是实现**。
 *
 * ## 数据从哪来
 *
 * 浏览器里的面板**不 import 服务端插件**（那是另一侧的 cordis 上下文）。
 * 宿主（profile 装配根 / Web 壳）负责把编排服务的只读面与两条事件桥接到这里，
 * 形状与 `ctx.structAnalysis` 对齐：
 *
 * ```js
 * {
 *   document(): ProjectDocument,          // 当前文档（服务端返回深副本）
 *   result(): AnalysisRun | undefined,    // 与当前输入绑定的结果
 *   readonly stale: boolean,              // 结果是否已过期
 *   checkSpecs(): readonly CheckSpec[],   // 已登记的验算规格
 *   runChecks(): readonly CheckResult[],  // 对最近一次结果跑验算
 *   on(event, handler): () => void,       // 订阅两条 struct/* 事件（可选）
 * }
 * ```
 *
 * 宿主通过 `api.structWorkbench`（可选扩展）或 `globalThis.__BIO_STRUCT_WORKBENCH__`
 * 交给插件。**没有数据源时面板显示等待提示，不假装有数据**。
 *
 * `on` 是可选：事件桥可能由宿主自己调用 {@link WorkbenchStore.applyEvent} 投递
 * （例如 SSE / WebSocket / 同进程 mock）。两条路径走同一套处理。
 *
 * ## 为什么过期时要把检查结果一起清掉
 *
 * 判据是**拿某次求解的位移/内力算出来的**。结果一过期，旧判据的"通过"
 * 就与用户眼前的模型对不上；只把数值区标灰、却留着旧判据，等于换个地方
 * 继续展示过期结论。因此 `stale` 一为真，`checks` 就清空。
 */

/** 两条结构事件名。与 `bio-plugin-struct-workbench` 的 `STRUCT_EVENTS` 同名。 */
export const STRUCT_EVENTS = {
  documentChanged: 'struct/document-changed',
  resultChanged: 'struct/result-changed',
}

/**
 * 读一个"可能是 getter、也可能是函数"的布尔状态。
 *
 * 服务面用 `readonly stale: boolean`；替身源可能写成函数。
 * 任何异常都折成 `true`（宁可显示"过期"，也不要误信旧结果）。
 */
function readStale(source) {
  try {
    const value = typeof source.stale === 'function' ? source.stale() : source.stale
    return value === true
  } catch {
    return true
  }
}

/** 把任意异常折成可显示的一行文本。 */
function messageOf(error) {
  return error instanceof Error ? error.message : String(error)
}

/** 创建一个视图状态容器。测试可以各建一个，客户端模块用文件末尾的单例。 */
export function createWorkbenchStore() {
  const listeners = new Set()
  const sourceDisposers = []

  let source = null
  let connected = false
  let groupMembersResolver = null

  const state = {
    connected,
    /** 当前文档；`null` = 尚未打开。 */
    document: null,
    /** 当前选中的实体：`{ kind: 'member' | 'section' | 'material' | 'group', id }`。 */
    selection: null,
    /** 最近一次成功结果；`undefined` = 没有可显示的结果。 */
    run: undefined,
    /** 结果是否过期（`run` 存在但输入哈希对不上，或源自己这么说）。 */
    stale: false,
    /** 规范验算判据；`undefined` = 未执行 / 不可用。 */
    checks: undefined,
    /** 已登记的验算规格（用来区分"没装规范插件"与"全跳过"）。 */
    checkSpecs: undefined,
    /** 验算无法执行时的可操作原因。 */
    checksError: null,
    /** 读文档失败的原因。 */
    documentError: null,
    /** 读结果失败的原因。 */
    resultError: null,
    /** 最近一次 `struct/document-changed` 的失效面。 */
    invalidated: [],
    /** 最近一次处理的事件名（测试与状态栏用）。 */
    lastEvent: null,
  }

  function emit() {
    for (const listener of [...listeners]) {
      try {
        listener(state)
      } catch (error) {
        // 一个订阅者炸了不该让其余面板一起白屏（与 bio-plugin-struct/client/store.js 同策略）。
        console.error('[bio-workbench-client] 面板订阅者执行失败', error)
      }
    }
  }

  function subscribe(listener) {
    if (typeof listener !== 'function') throw new Error('subscribe 需要函数')
    listeners.add(listener)
    return () => {
      listeners.delete(listener)
    }
  }

  /**
   * 重新从数据源读取。
   *
   * 每一步单独 try：`document()` 成功而 `runChecks()` 失败时（例如结果过期）
   * 仍应能显示模型树，并如实给出验算失败原因。
   */
  function refresh() {
    if (source === null) return

    state.documentError = null
    try {
      state.document = typeof source.document === 'function' ? source.document() : null
    } catch (error) {
      state.document = null
      state.documentError = messageOf(error)
    }

    state.resultError = null
    try {
      state.run = typeof source.result === 'function' ? source.result() : undefined
    } catch (error) {
      state.run = undefined
      state.resultError = messageOf(error)
    }

    state.stale = readStale(source)

    state.checkSpecs = undefined
    if (typeof source.checkSpecs === 'function') {
      try {
        state.checkSpecs = source.checkSpecs()
      } catch {
        // 规格表读不到不影响模型与结果；按"未配置"处理，不编造通过。
        state.checkSpecs = undefined
      }
    }

    state.checks = undefined
    state.checksError = null
    if (state.run !== undefined && !state.stale && typeof source.runChecks === 'function') {
      try {
        state.checks = source.runChecks()
      } catch (error) {
        // 没有结果 / 结果过期时验算会拒绝——这是**正常装配状态**，不是崩溃。
        state.checksError = messageOf(error)
      }
    }
  }

  function disconnect() {
    for (const dispose of sourceDisposers.splice(0)) {
      try {
        dispose()
      } catch (error) {
        console.error('[bio-workbench-client] 解除事件订阅失败', error)
      }
    }
    source = null
    state.connected = false
  }

  /**
   * 绑定数据源并订阅两条事件。
   *
   * 返回解除函数；重复 `connect` 会先解除旧的，避免一个面板收到两份通知。
   */
  function connect(nextSource) {
    if (
      nextSource === null ||
      (typeof nextSource !== 'object' && typeof nextSource !== 'function')
    ) {
      throw new Error('结构工作台数据源无效：需要一个对象（至少提供 document()）')
    }
    if (typeof nextSource.document !== 'function') {
      throw new Error(
        '结构工作台数据源缺少 document()：面板无法读取当前文档。' +
          '请让宿主桥接 ctx.structAnalysis 的只读面（document / result / stale / checkSpecs / runChecks）。',
      )
    }

    disconnect()
    source = nextSource
    state.connected = true

    if (typeof nextSource.on === 'function') {
      for (const event of [STRUCT_EVENTS.documentChanged, STRUCT_EVENTS.resultChanged]) {
        try {
          const dispose = nextSource.on(event, (payload) => applyEvent(event, payload))
          if (typeof dispose === 'function') sourceDisposers.push(dispose)
        } catch (error) {
          // 订阅失败不影响首屏（refresh 仍能读到当前状态），但如实记录：
          // 没有订阅就没有后续更新，用户会看到"界面不刷新"。
          console.error(`[bio-workbench-client] 订阅 ${event} 失败`, error)
        }
      }
    }

    refresh()
    emit()
    return () => {
      // 只解除自己那一次连接：重复 connect 后旧 disposer 不能把新数据源关掉。
      if (source !== nextSource) return
      disconnect()
      emit()
    }
  }

  /** 测试 / 宿主直接换文档（不经过服务面）。 */
  function setDocument(document) {
    state.document = document ?? null
    state.documentError = null
    emit()
  }

  /**
   * 测试 / 宿主直接设置结果与验算。
   *
   * `stale` 为真时**同时清掉判据**：过期结果与由它算出的判据必须一起消失。
   */
  function setResult(run, options = {}) {
    state.run = run
    state.stale = options.stale === true
    state.checks = state.stale ? undefined : options.checks
    state.checkSpecs = options.checkSpecs
    state.checksError = state.stale ? null : (options.checksError ?? null)
    emit()
  }

  /** 只更新验算（结果没变时用）。 */
  function setChecks(checks, checkSpecs, checksError = null) {
    if (state.stale) {
      state.checks = undefined
      state.checksError = null
      emit()
      return
    }
    state.checks = checks
    state.checkSpecs = checkSpecs
    state.checksError = checksError
    emit()
  }

  /** 选择实体（界面状态，不是文档编辑；不会触发 document-changed）。 */
  function select(selection) {
    state.selection = selection ?? null
    emit()
  }

  /** 由宿主提供特化插件的 `GroupKindSpec.resolve()` 结果；缺省时模型树按标高回退。 */
  function setGroupMembersResolver(resolver) {
    groupMembersResolver = typeof resolver === 'function' ? resolver : null
    emit()
  }

  /**
   * 投递一条结构事件。
   *
   * 有数据源时**重新读源**（事件只是"变了"的通知，载荷不带完整文档）；
   * 没有数据源时用载荷与本地状态推进，供手工夹具与测试使用。
   */
  function applyEvent(event, payload) {
    if (event === STRUCT_EVENTS.documentChanged) {
      state.lastEvent = event
      state.invalidated = Array.isArray(payload?.invalidated) ? [...payload.invalidated] : []
      if (source !== null) {
        refresh()
      } else if (state.run !== undefined) {
        // 没有源可查时按契约的最保守解释：文档变了，旧结果不再可信。
        state.stale = true
        state.checks = undefined
        state.checksError = null
      }
      emit()
      return
    }

    if (event === STRUCT_EVENTS.resultChanged) {
      state.lastEvent = event
      if (payload?.run !== undefined) {
        state.run = payload.run
        state.stale = false
        // 新结果与旧判据不再对应；有源时下面会重跑验算。
        state.checks = undefined
        state.checksError = null
      }
      if (source !== null) refresh()
      emit()
      return
    }

    // 不认识的平台事件一律忽略：客户端插件只订阅结构领域的两条。
  }

  return {
    get state() {
      return state
    },
    get groupMembersResolver() {
      return groupMembersResolver
    },
    subscribe,
    connect,
    disconnect,
    refresh,
    setDocument,
    setResult,
    setChecks,
    select,
    setGroupMembersResolver,
    applyEvent,
  }
}

/**
 * 客户端插件默认使用的那一份。
 *
 * 面板描述符默认绑定它；测试用 `createWorkbenchStore()` 各建一份，
 * 避免用例之间通过单例串味。
 */
export const store = createWorkbenchStore()
