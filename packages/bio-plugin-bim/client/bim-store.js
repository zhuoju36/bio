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

import { buildSpatialIndex, bytesToBase64 } from './logic.js'
import { createIfcClient } from './bim-api.js'

/** 几何分页大小：chunk 粒度；M1 一页 64 个 chunk，足以覆盖 fixture。 */
export const GEOMETRY_PAGE_LIMIT = 64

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
    geometry: {
      loading: false,
      loadedChunks: 0,
      totalChunks: 0,
      generated: false,
      elapsedMs: null,
      stats: null,
      error: null,
    },
    selectedId: null,
    selectedElement: null,
    propertySets: [],
    propertiesLoading: false,
    propertiesError: null,
    hiddenStoreys: new Set(),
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
      geometry: {
        loading: true,
        loadedChunks: 0,
        totalChunks: 0,
        generated: false,
        elapsedMs: null,
        stats: null,
        error: null,
      },
      selectedId: null,
      selectedElement: null,
      propertySets: [],
      propertiesLoading: false,
      propertiesError: null,
      hiddenStoreys: new Set(),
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
    set({ tree, index })
    // 不 await：树先显示，几何分页到达后 store 再通知视口。
    void loadGeometry(seq)
    return tree
  }

  async function loadGeometry(seq) {
    setGeometry({ loading: true, error: null })
    const collected = []
    let offset = 0
    let firstMeta = null
    let guard = 0
    try {
      for (;;) {
        guard += 1
        if (guard > 10000) {
          throw new Error('几何分页次数超过 10000，已中止（服务端 total 可能不稳定）。')
        }
        const page = await client.geometry(offset, GEOMETRY_PAGE_LIMIT)
        if (seq !== openSeq) return
        if (firstMeta === null) firstMeta = page.meta ?? null
        const chunks = Array.isArray(page.chunks) ? page.chunks : []
        collected.push(...chunks)
        offset += chunks.length
        const total = Number.isFinite(page.meta?.total) ? page.meta.total : offset
        setGeometry({
          loadedChunks: collected.length,
          totalChunks: total,
          generated: Boolean(page.meta?.generated ?? firstMeta?.generated),
          elapsedMs: page.meta?.elapsedMs ?? firstMeta?.elapsedMs ?? null,
        })
        if (chunks.length === 0 || offset >= total) break
      }
      if (seq !== openSeq) return
      set({
        chunks: collected,
        geometry: {
          loading: false,
          loadedChunks: collected.length,
          totalChunks: collected.length,
          generated: Boolean(firstMeta?.generated),
          elapsedMs: firstMeta?.elapsedMs ?? null,
          stats: firstMeta?.stats ?? null,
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

  async function selectElement(id) {
    const element = state.index?.elements.get(id) ?? state.index?.elementsByGuid?.get(id) ?? null
    if (element === null) return null
    set({
      selectedId: element.id,
      selectedElement: element,
      propertySets: [],
      propertiesLoading: true,
      propertiesError: null,
    })
    try {
      const payload = await client.properties(element.id)
      if (state.selectedId !== element.id) return element
      set({
        propertySets: Array.isArray(payload?.propertySets) ? payload.propertySets : [],
        propertiesLoading: false,
      })
    } catch (error) {
      if (state.selectedId !== element.id) return element
      const info = errorOf(error)
      set({ propertiesLoading: false, propertiesError: info })
      notify(`读取构件属性失败：${info.message}`, 'error')
    }
    return element
  }

  function clearSelection() {
    set({
      selectedId: null,
      selectedElement: null,
      propertySets: [],
      propertiesLoading: false,
      propertiesError: null,
    })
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

  /** 显示全部：清掉隔离、楼层单选与逐层隐藏。 */
  function showAll() {
    set({
      isolatedId: null,
      soloStoreyId: null,
      hiddenStoreys: new Set(),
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

  function fitAll() {
    if (viewport === null || typeof viewport.fitAll !== 'function') {
      notify('视口还没有挂载，暂时不能缩放到全部。', 'warn')
      return false
    }
    return viewport.fitAll() !== false
  }

  function getView() {
    return {
      hiddenStoreys: state.hiddenStoreys,
      soloStoreyId: state.soloStoreyId,
      isolatedId: state.isolatedId,
    }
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
    clearSelection,
    toggleStoreyHidden,
    setStoreyHidden,
    setSoloStorey,
    isolateSelected,
    showAll,
    setQuery,
    toggleCollapsed,
    setCollapsed,
    registerViewport,
    fitAll,
    dispose,
  }
}
