/**
 * BIM 客户端**会话状态**（单一事实来源）。
 *
 * 左栏树、右栏属性、主视口三个面板与 Ribbon 命令都读写同一个 store，避免
 * "树里选了构件、属性面板不知道"这类分裂。store 不 import three/DOM，
 * 通过注入的 `client` 访问 `/api/ifc/*`，因此可以在 Node 里用假 client
 * 测试打开/替换/过滤/选择映射（见 `client/bim-store.test.js`）。
 *
 * ## 为什么几何单独加载
 *
 * 打开文件后先拿 summary + tree（快），几何第一次请求会触发整模型三角化
 * （M0 实测 5000 墙约 0.3–0.4 s，见 ADR-0058 §6）。树先出现、几何随后
 * 分页到达，用户能立刻看到模型结构；`geometry.loading` 让视口显示进度，
 * 而不是让整个打开动作卡在空白页上。
 *
 * ## 状态不可变
 *
 * 每次更新都替换 state 对象并递增 revision；面板据此判断是否重画。Set 也
 * 每次新建，避免订阅者拿到的旧快照被后续变更"隔空改写"。
 */

import {
  buildSpatialIndex,
  bytesToBase64,
  defaultCollapsedIds,
  visibleElementIds,
} from './logic.js'
import { createIfcClient } from './bim-api.js'

/**
 * 几何分页大小。
 *
 * v2 契约 `limit` 最大 512：一页最多 512 个 chunk 合并成一份 buffer，页数从
 * "32031 个 chunk" 降到约 63 页（148 MB 模型）。旧 v1 服务端同样接受 512
 * （`bio-plugin-ifc/src/http.ts` 的 `limit` 上限），所以两条路径共用一个值。
 */
export const GEOMETRY_PAGE_LIMIT = 512

/** v2 空页但 pending 时的重试次数上限：服务端还在三角化时不要空转请求。 */
const PENDING_EMPTY_RETRIES = 3

/** 初始状态（关闭/未打开）。 */
export function createInitialState() {
  return {
    status: 'idle',
    error: null,
    sessionId: null,
    name: null,
    summary: null,
    diagnostics: [],
    source: null,
    tree: null,
    index: null,
    chunks: [],
    /**
     * v2 合并分页（BIFC2）。store 每收到一页就把**新数组**放进 state，视口据
     * 前缀身份增量入场景；v1 旧服务端时始终为空，走 `chunks`。
     */
    pages: [],
    geometry: {
      loading: false,
      loadedChunks: 0,
      totalChunks: 0,
      /** 'BIFC1' | 'BIFC2' | null：首包魔数探测出来的格式。 */
      format: null,
      /** v2 服务端还有未生成完的 chunk（`meta.pending`）。 */
      pending: false,
      loadedPages: 0,
      generated: false,
      elapsedMs: null,
      stats: null,
      error: null,
    },
    /**
     * 多选：去重、顺序稳定（先选在前）。`selectedId` 是**主选中**（最后加入
     * 的那个，通常就是用户刚点的构件），供属性面板/功能区沿用单选语义。
     */
    selectedIds: [],
    selectedId: null,
    /** 主选中对象（`selectedIds` 的最后一项）；多选时属性面板不读它。 */
    selectedElement: null,
    /** 选中构件对象数组（与 `selectedIds` 同序），供多选统计/树高亮。 */
    selectedElements: [],
    propertySets: [],
    propertiesLoading: false,
    propertiesError: null,
    hiddenStoreys: new Set(),
    /**
     * 逐构件隐藏（「隐藏选中」）。楼层过滤/隔离是"范围"状态，这个是
     * "这个构件现在别显示"；两者独立，恢复统一走「显示全部」。
     */
    hiddenElements: new Set(),
    soloStoreyId: null,
    isolatedId: null,
    query: '',
    collapsed: new Set(),
    revision: 0,
  }
}

function defaultNotify() {}

/**
 * 创建 store。
 *
 * @param {{ client?: ReturnType<typeof createIfcClient>, notify?: (message: string, kind?: string) => void }} options
 */
export function createBimStore(options = {}) {
  const client = options.client ?? createIfcClient()
  const notify = options.notify ?? defaultNotify
  const listeners = new Set()

  let state = createInitialState()
  /** 打开/关闭的序号：迟到的旧响应不得覆盖新状态。 */
  let openSeq = 0
  /** 视口注册的适配器（fitAll 等）；没挂载时为 null。 */
  let viewport = null

  function getState() {
    return state
  }

  function subscribe(listener) {
    if (typeof listener !== 'function') return () => {}
    listeners.add(listener)
    return () => {
      listeners.delete(listener)
    }
  }

  function emit() {
    for (const listener of [...listeners]) {
      try {
        listener(state)
      } catch (error) {
        // 一个面板画失败不能拖垮其它面板；错误留在控制台，界面照常接收后续状态。
        console.error('[bio-plugin-bim] 订阅者刷新失败', error)
      }
    }
  }

  function set(patch) {
    state = { ...state, ...patch, revision: state.revision + 1 }
    emit()
  }

  function setGeometry(patch) {
    set({ geometry: { ...state.geometry, ...patch } })
  }

  function errorOf(error) {
    return {
      code: typeof error?.code === 'string' ? error.code : 'unknown-error',
      message: error instanceof Error ? error.message : String(error),
    }
  }

  function handleOpenError(error, seq) {
    if (seq !== openSeq) return null
    const info = errorOf(error)
    // 已经有旧会话时不要把界面切成错误态：旧模型还能看，错误用提示条说明。
    set({ status: state.sessionId === null ? 'error' : 'open', error: info })
    notify(info.message, 'error')
    return info
  }

  async function install(opened, seq) {
    if (seq !== openSeq) return null
    set({
      status: 'open',
      error: null,
      sessionId: opened?.sessionId ?? null,
      name: opened?.source?.name ?? null,
      summary: opened?.summary ?? null,
      diagnostics: Array.isArray(opened?.diagnostics) ? opened.diagnostics : [],
      source: opened?.source ?? null,
      tree: null,
      index: null,
      chunks: [],
      pages: [],
      geometry: {
        loading: true,
        loadedChunks: 0,
        totalChunks: 0,
        format: null,
        pending: false,
        loadedPages: 0,
        generated: false,
        elapsedMs: null,
        stats: null,
        error: null,
      },
      selectedIds: [],
      selectedId: null,
      selectedElement: null,
      selectedElements: [],
      propertySets: [],
      propertiesLoading: false,
      propertiesError: null,
      hiddenStoreys: new Set(),
      hiddenElements: new Set(),
      soloStoreyId: null,
      isolatedId: null,
      query: '',
      collapsed: new Set(),
    })

    let treePayload
    try {
      treePayload = await client.tree()
    } catch (error) {
      // 树都没拿到：几何也不会开始，别让状态条永远停在"几何加载中"。
      setGeometry({ loading: false })
      handleOpenError(error, seq)
      return null
    }
    if (seq !== openSeq) return null
    const tree = treePayload?.tree ?? null
    const index = tree === null ? null : buildSpatialIndex(tree)
    // 默认只展开到楼层：构件/装配节点收起，首屏行数从数万降到"楼层数 + 3"。
    // 这是**初始**集合；之后用户点开的折叠状态由 toggleCollapsed 维护，不再重置。
    const collapsed = tree === null ? new Set() : defaultCollapsedIds(tree)
    set({ tree, index, collapsed })
    // 不 await：树先显示，几何分页到达后 store 再通知视口。
    void loadGeometry(seq)
    return tree
  }

  /**
   * 拉几何分页（v2 合并页优先，v1 兼容）。
   *
   * ## 为什么 v2 每页都 set 一次
   *
   * 旧实现把全部 chunk 收进数组，最后一次性 set → 视口要等所有页到齐才
   * 开始建几何（148 MB 模型 200 s 才完成 4480 chunk 的观感）。v2 契约的
   * 合并页本身就能独立渲染，所以每页到达就推进状态：视口分帧入场景、进度条
   * 实时走动，用户先看到已到达的部分。
   *
   * 分页循环按任务契约：
   * `offset >= total && pending === false` 才停；`limit=512`。
   *
   * ## 格式探测
   *
   * 首包解码结果的 `format` 决定后续路径（BIFC2 → 合并页；BIFC1 → 旧 chunk
   * 列表）。探测放在客户端而不是版本协商：旧服务端会忽略 `merge=1`，返回的
   * 仍是 BIFC1，客户端不需要"新服务端才可用"的开关。
   */
  async function loadGeometry(seq) {
    setGeometry({
      loading: true,
      loadedChunks: 0,
      totalChunks: 0,
      format: null,
      pending: false,
      loadedPages: 0,
      generated: false,
      elapsedMs: null,
      stats: null,
      error: null,
    })
    set({ pages: [], chunks: [] })

    const pages = []
    const collectedChunks = []
    let offset = 0
    let firstMeta = null
    let format = null
    let guard = 0
    let pendingEmptyRetries = 0
    try {
      for (;;) {
        guard += 1
        if (guard > 10000) {
          throw new Error('几何分页次数超过 10000，已中止（服务端 total 可能不稳定）。')
        }
        const page = await client.geometry(offset, GEOMETRY_PAGE_LIMIT, { merge: true, normals: false })
        if (seq !== openSeq) return
        if (format === null) {
          format = page.format === 'BIFC2' ? 'BIFC2' : 'BIFC1'
          firstMeta = page.meta ?? null
        }
        const pageChunks = Array.isArray(page.chunks) ? page.chunks : []
        const meta = page.meta ?? {}
        const total = Number.isFinite(meta.total) ? Number(meta.total) : offset + pageChunks.length
        const elapsedMs = meta.elapsedMs ?? firstMeta?.elapsedMs ?? null
        const generated = Boolean(meta.generated ?? firstMeta?.generated)

        if (format === 'BIFC2') {
          // 合并页保留完整解码结果（positions/indices/区间），视口增量建 mesh。
          pages.push(page)
          offset += pageChunks.length
          const pending = meta.pending === true
          set({
            pages: [...pages],
            geometry: {
              ...state.geometry,
              loading: true,
              loadedChunks: offset,
              totalChunks: Math.max(total, offset),
              format,
              pending,
              loadedPages: pages.length,
              generated,
              elapsedMs,
              stats: meta.stats ?? state.geometry.stats,
              error: null,
            },
          })
          if (!pending && offset >= total) break
          if (pageChunks.length === 0) {
            // pending=true 但这一页没有新 chunk：给服务端几次机会，避免空转。
            pendingEmptyRetries += 1
            if (!pending || pendingEmptyRetries > PENDING_EMPTY_RETRIES) break
            await new Promise((resolve) => setTimeout(resolve, 0))
            continue
          }
          pendingEmptyRetries = 0
          continue
        }

        // v1：收集所有 chunk，最后一次性交给视口（旧路径，不改变 M1 行为）。
        collectedChunks.push(...pageChunks)
        offset += pageChunks.length
        setGeometry({
          loading: true,
          loadedChunks: collectedChunks.length,
          totalChunks: Math.max(total, offset),
          format,
          pending: false,
          loadedPages: 0,
          generated,
          elapsedMs,
          stats: meta.stats ?? state.geometry.stats,
        })
        if (pageChunks.length === 0 || offset >= total) break
      }
      if (seq !== openSeq) return
      const stats = firstMeta?.stats ?? state.geometry.stats ?? null
      set({
        chunks: format === 'BIFC1' ? collectedChunks : [],
        pages: format === 'BIFC2' ? pages : [],
        geometry: {
          loading: false,
          loadedChunks: format === 'BIFC1' ? collectedChunks.length : offset,
          totalChunks: format === 'BIFC1' ? collectedChunks.length : offset,
          format,
          pending: false,
          loadedPages: format === 'BIFC2' ? pages.length : 0,
          generated: Boolean(firstMeta?.generated ?? state.geometry.generated),
          elapsedMs: firstMeta?.elapsedMs ?? state.geometry.elapsedMs ?? null,
          stats,
          error: null,
        },
      })
    } catch (error) {
      if (seq !== openSeq) return
      const info = errorOf(error)
      setGeometry({ loading: false, error: info })
      notify(`几何加载失败：${info.message}`, 'error')
    }
  }

  async function openPath(path) {
    const seq = ++openSeq
    set({ status: 'opening', error: null })
    try {
      const opened = await client.openPath(path)
      if (seq !== openSeq) return null
      await install(opened, seq)
      return opened
    } catch (error) {
      handleOpenError(error, seq)
      return null
    }
  }

  async function openBase64(bytesBase64, name) {
    const seq = ++openSeq
    set({ status: 'opening', error: null })
    try {
      const opened = await client.openBase64(bytesBase64, name)
      if (seq !== openSeq) return null
      await install(opened, seq)
      return opened
    } catch (error) {
      handleOpenError(error, seq)
      return null
    }
  }

  /** 浏览器拖拽：File/ArrayBuffer → base64 → bytesBase64。 */
  async function openArrayBuffer(arrayBuffer, name) {
    return openBase64(bytesToBase64(new Uint8Array(arrayBuffer)), name)
  }

  async function close() {
    const wasOpen = state.sessionId !== null
    openSeq += 1
    if (wasOpen) {
      try {
        await client.close()
      } catch (error) {
        // 关闭失败不阻止本地清空：服务端会话可能已经因为切换 profile 没了。
        notify(`关闭 IFC 会话失败：${errorOf(error).message}`, 'warn')
      }
    }
    const next = createInitialState()
    next.revision = state.revision + 1
    state = next
    emit()
    return wasOpen
  }

  /**
   * 属性请求序号：**每次选择变化都递增**。
   *
   * 单选详情是异步请求；用户可能在请求返回前又点了别的构件、Shift 加选成
   * 多选、或框选替换了整组。只有"发起请求时的序号仍然是最新，且现在仍是
   * 单选同一个构件"才允许把响应写进状态，否则旧响应会把属性面板改成上一个
   * 构件的内容（或把多选统计覆盖成一份详情）。
   */
  let propertiesSeq = 0

  /** 按 id/GUID 解析构件；索引未就绪或查不到返回 null。 */
  function elementOf(id) {
    if (typeof id !== 'string' || id === '') return null
    return state.index?.elements.get(id) ?? state.index?.elementsByGuid?.get(id) ?? null
  }

  /** 把任意输入（id / GUID）规范化成去重后的构件 id 列表（输入顺序）。 */
  function normalizeSelectionIds(ids) {
    const list = Array.isArray(ids) ? ids : []
    const result = []
    const seen = new Set()
    for (const raw of list) {
      const element = elementOf(typeof raw === 'string' ? raw : String(raw ?? ''))
      if (element === null || seen.has(element.id)) continue
      seen.add(element.id)
      result.push(element.id)
    }
    return result
  }

  /**
   * 写入选择状态并返回"需要拉属性的唯一构件"（多选/空选返回 null）。
   *
   * 主选中 = 数组最后一项：点选/加选时它就是用户刚操作的那个；框选时是
   * 候选顺序里最后命中的构件。属性面板在单选时读 `selectedElement`，多选时
   * 只做计数与类型统计，不请求任何单个构件的属性集。
   */
  function applySelection(ids) {
    propertiesSeq += 1
    const elements = []
    for (const id of ids) {
      const element = state.index?.elements.get(id) ?? null
      if (element !== null) elements.push(element)
    }
    const selectedIds = elements.map((element) => element.id)
    const primary = elements.length > 0 ? elements[elements.length - 1] : null
    const single = elements.length === 1 ? elements[0] : null
    set({
      selectedIds,
      selectedId: primary === null ? null : primary.id,
      selectedElement: primary,
      selectedElements: elements,
      propertySets: [],
      propertiesLoading: single !== null,
      propertiesError: null,
    })
    return single
  }

  /** 拉单选构件的属性集；序号/当前选择不匹配的迟到响应直接丢弃。 */
  async function loadProperties(element, seq) {
    try {
      const payload = await client.properties(element.id)
      if (seq !== propertiesSeq) return
      if (state.selectedIds.length !== 1 || state.selectedId !== element.id) return
      set({
        propertySets: Array.isArray(payload?.propertySets) ? payload.propertySets : [],
        propertiesLoading: false,
      })
    } catch (error) {
      if (seq !== propertiesSeq) return
      if (state.selectedIds.length !== 1 || state.selectedId !== element.id) return
      const info = errorOf(error)
      set({ propertiesLoading: false, propertiesError: info })
      notify(`读取构件属性失败：${info.message}`, 'error')
    }
  }

  /** 单选（替换整组）：树里单击、点选视口构件都走这里。 */
  async function selectElement(id) {
    const element = elementOf(id)
    if (element === null) return null
    const single = applySelection([element.id])
    if (single !== null) await loadProperties(single, propertiesSeq)
    return element
  }

  /**
   * 多选入口（框选/Shift 点选/加选命令）。
   *
   * 模式口径：
   *  - `replace`（默认）：用 `ids` 替换整组；
   *  - `add`：保留现有选择，把新 id 追加到末尾（已在集合里的不重复追加）；
   *  - `toggle`：现有集合里有的移除、没有的追加（Ctrl/Cmd 点选/框选）。
   *
   * `ids` 支持 expressID 字符串或 GUID；未知 id 静默忽略（框选候选里可能混
   * 入树外构件，不能因为一条查不到就丢掉整次框选）。返回写入后的 id 快照，
   * 便于调用方做状态提示。
   */
  function selectElements(ids, options = {}) {
    const mode = options?.mode === 'add' || options?.mode === 'toggle' ? options.mode : 'replace'
    const incoming = normalizeSelectionIds(ids)
    let next
    if (mode === 'replace') {
      next = incoming
    } else if (mode === 'add') {
      next = [...state.selectedIds]
      const seen = new Set(next)
      for (const id of incoming) {
        if (seen.has(id)) continue
        seen.add(id)
        next.push(id)
      }
    } else {
      // toggle：先按"当前集合"判定，再一次性过滤/追加，保持剩余项原顺序。
      const current = new Set(state.selectedIds)
      const removed = new Set()
      const appended = []
      for (const id of incoming) {
        if (current.has(id)) {
          current.delete(id)
          removed.add(id)
        } else {
          current.add(id)
          appended.push(id)
        }
      }
      next = state.selectedIds.filter((id) => !removed.has(id)).concat(appended)
    }
    const single = applySelection(next)
    if (single !== null) {
      // 不 await：框选/Shift 点选是交互动作，属性异步到达后由面板刷新。
      void loadProperties(single, propertiesSeq)
    }
    return [...state.selectedIds]
  }

  function clearSelection() {
    propertiesSeq += 1
    set({
      selectedIds: [],
      selectedId: null,
      selectedElement: null,
      selectedElements: [],
      propertySets: [],
      propertiesLoading: false,
      propertiesError: null,
    })
  }

  /**
   * 当前可见构件 id（功能区「全选/反选」的候选集）。
   *
   * 按 `state` 对象身份缓存：store 每次更新都会换新对象，隐藏/隔离/楼层/
   * 选择任意一项变化都会自动失效；同一次功能区 refresh 里三个按钮各问一次
   * 也只扫描一遍 24k 构件，而不是三遍。
   */
  let visibleCache = { state: null, ids: [] }
  function getVisibleIds() {
    if (visibleCache.state === state) return visibleCache.ids
    const ids = state.index === null ? [] : visibleElementIds(state.index, getView())
    visibleCache = { state, ids }
    return ids
  }

  /**
   * 全选可见构件（隐藏/隔离/楼层过滤之外的一律不选）。
   *
   * 走 `selectElements(ids, { mode: 'replace' })`：一次写入 + 一次 emit，
   * 树/属性/视口各自按新状态刷新；不重建几何（高亮只改顶点色区间）。
   *
   * @returns {number} 选中的可见构件数；0 表示没有可见构件（调用方据此提示）
   */
  function selectAllVisible() {
    const ids = getVisibleIds()
    if (ids.length === 0) return 0
    selectElements(ids, { mode: 'replace' })
    return ids.length
  }

  /**
   * 反选：在**当前可见集合**里，已选的移出、未选的加入。
   *
   * 结果 = 可见集合 ∖ 已选集合（而不是"全库 ∖ 已选"）：不可见构件不应被
   * 反选偷偷加回来，否则用户刚隐藏的楼层会重新出现在选择集里。
   *
   * @returns {number} 反选后选中的构件数
   */
  function invertVisibleSelection() {
    const ids = getVisibleIds()
    if (ids.length === 0) return 0
    const selected = new Set(state.selectedIds)
    const next = ids.filter((id) => !selected.has(id))
    selectElements(next, { mode: 'replace' })
    return next.length
  }

  function toggleStoreyHidden(id) {
    if (typeof id !== 'string' || id === '') return
    const next = new Set(state.hiddenStoreys)
    if (next.has(id)) next.delete(id)
    else next.add(id)
    set({ hiddenStoreys: next })
  }

  function setStoreyHidden(id, hidden) {
    if (typeof id !== 'string' || id === '') return
    const next = new Set(state.hiddenStoreys)
    if (hidden) next.add(id)
    else next.delete(id)
    set({ hiddenStoreys: next })
  }

  function setSoloStorey(id) {
    // 'all' 是功能区下拉的"全部楼层"值；store 内部用 null 表示不过滤。
    const next = typeof id === 'string' && id !== '' && id !== 'all' ? id : null
    set({ soloStoreyId: next })
  }

  function isolateSelected() {
    if (state.selectedId === null) {
      notify('请先在模型树里选择一个构件，再使用「隔离选中」。', 'warn')
      return false
    }
    set({ isolatedId: state.selectedId })
    return true
  }

  /**
   * 隐藏当前选中构件（「显示」组的「隐藏选中」）。
   *
   * 只加进 `hiddenElements`，不动隔离/楼层状态：逐构件隐藏与"看哪一段模型"
   * 是两件事，混在一起会让「显示全部」之外没有第二个能解释当前画面的入口。
   * 多选时隐藏整组（与"选中了什么就操作什么"一致）；整组都已隐藏时返回
   * false 并提示——重复点是用户可感知的空操作。
   */
  function hideSelected() {
    if (state.selectedIds.length === 0) {
      notify('请先在模型树里选择一个构件，再使用「隐藏选中」。', 'warn')
      return false
    }
    const next = new Set(state.hiddenElements)
    let added = 0
    for (const id of state.selectedIds) {
      if (next.has(id)) continue
      next.add(id)
      added += 1
    }
    if (added === 0) {
      notify('选中构件已经隐藏；用「显示全部」恢复。', 'warn')
      return false
    }
    set({ hiddenElements: next })
    return true
  }

  /** 显示全部：清掉隔离、楼层单选、逐层隐藏与逐构件隐藏。 */
  function showAll() {
    set({
      isolatedId: null,
      soloStoreyId: null,
      hiddenStoreys: new Set(),
      hiddenElements: new Set(),
    })
  }

  function setQuery(query) {
    set({ query: typeof query === 'string' ? query : '' })
  }

  function toggleCollapsed(id) {
    if (typeof id !== 'string' || id === '') return
    const next = new Set(state.collapsed)
    if (next.has(id)) next.delete(id)
    else next.add(id)
    set({ collapsed: next })
  }

  function setCollapsed(id, collapsed) {
    if (typeof id !== 'string' || id === '') return
    const next = new Set(state.collapsed)
    if (collapsed) next.add(id)
    else next.delete(id)
    set({ collapsed: next })
  }

  function registerViewport(handle) {
    viewport = handle ?? null
    return () => {
      if (viewport === handle) viewport = null
    }
  }

  /** 缩放到全部可见几何。 */
  function fitAll() {
    if (viewport === null || typeof viewport.fitAll !== 'function') {
      notify('视口还没有挂载，暂时不能缩放到全部。', 'warn')
      return false
    }
    return viewport.fitAll() !== false
  }

  /**
   * 缩放到当前选中构件的包围盒（「显示」组的「缩放到选择」）。
   *
   * 包围盒来自 provider 建页时缓存的 chunk 包围盒（O(chunk)），不重新扫顶点；
   * 没有选中或视口尚未挂载时明确提示，而不是让相机停在原地像没反应。
   */
  function fitSelected() {
    if (state.selectedId === null) {
      notify('请先在模型树里选择一个构件，再使用「缩放到选择」。', 'warn')
      return false
    }
    if (viewport === null || typeof viewport.fitElement !== 'function') {
      notify('视口还没有挂载，暂时不能缩放到选择。', 'warn')
      return false
    }
    return viewport.fitElement(state.selectedId) !== false
  }

  function getView() {
    return {
      hiddenStoreys: state.hiddenStoreys,
      hiddenElements: state.hiddenElements,
      soloStoreyId: state.soloStoreyId,
      isolatedId: state.isolatedId,
    }
  }

  /** 视口调试快照（Playwright 验收读相机姿态；没挂载时为 null）。 */
  function getViewportDebug() {
    return viewport !== null && typeof viewport.debug === 'function' ? viewport.debug() : null
  }

  /**
   * 构件包围盒中心在**客户端坐标**里的位置（Playwright 点选/框选定位用）。
   *
   * 与 `getViewportDebug` 一样是诊断入口，不参与界面逻辑：真实用户用鼠标，
   * 验收脚本没有"眼睛"，需要同一个相机/视口矩阵把构件投影到屏幕上。
   */
  function getElementScreenPoint(id) {
    if (viewport === null || typeof viewport.elementScreenPoint !== 'function') return null
    return viewport.elementScreenPoint(id)
  }

  function dispose() {
    listeners.clear()
    viewport = null
  }

  return {
    client,
    getState,
    subscribe,
    getView,
    openPath,
    openBase64,
    openArrayBuffer,
    close,
    selectElement,
    selectElements,
    clearSelection,
    getVisibleIds,
    selectAllVisible,
    invertVisibleSelection,
    toggleStoreyHidden,
    setStoreyHidden,
    setSoloStorey,
    isolateSelected,
    hideSelected,
    showAll,
    setQuery,
    toggleCollapsed,
    setCollapsed,
    registerViewport,
    fitAll,
    fitSelected,
    getViewportDebug,
    getElementScreenPoint,
    dispose,
  }
}
