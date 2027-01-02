/**
 * 一个 IFC **链接会话**的状态（多链接项目的"每链接一层"）。
 *
 * 左栏树、右栏属性、主视口三个面板与 Ribbon 命令都不直接读这个 store：
 * `project-store.js` 为**每个链接**创建一个，汇总成项目级状态。这样
 * "楼层过滤/隐藏/隔离/选择"天然按链接隔离（`(linkId, elementId)`），不会
 * 因为两个 IFC 恰好有同一个 expressID 而串台。
 *
 * store 不 import three/DOM，通过注入的 `client` 访问 `/api/ifc/*`，因此可以
 * 在 Node 里用假 client 测试树/过滤/选择映射（见 `client/bim-store.test.js`）。
 *
 * ## 链接与会话
 *
 * 会话由宿主的多链接注册表（`bio-plugin-ifc` 的 `IfcLinkRegistry`）持有，
 * 客户端**不**调用 `/api/ifc/open`：`attach(link)` 拿记录里的 summary/source
 * 直接读 `?link=<id>` 的树与几何。卸载链接走项目 store 的 DELETE（宿主关闭
 * 会话），本 store 只 `detach()` 丢弃本地状态。
 *
 * ## 为什么几何单独加载
 *
 * 树先出现、几何随后分页到达，用户能立刻看到结构；`geometry.loading` 让
 * 视口显示进度，而不是让打开动作卡在空白页。多个链接的几何由项目 store
 * 的**串行闸门**排队，避免同时三角化几份大模型把内存打爆。
 *
 * ## 状态不可变
 *
 * 每次更新都替换 state 对象并递增 revision；面板据此判断是否重画。Set 也
 * 每次新建，避免订阅者拿到的旧快照被后续变更"隔空改写"。
 */

import { t } from './i18n.js'
import {
  buildSpatialIndex,
  defaultCollapsedIds,
  normalizePropertyColorRule,
  propertyColorForValues,
  visibleElementIds,
} from '@building-in-one/bio-bim-view'
import { chunkBounds } from './geometry-page.js'
import {
  DEFAULT_TRIANGLE_BUDGET,
  UNASSIGNED_STOREY_KEY,
  normalizeMaxCachedStoreys,
  normalizeTriangleBudget,
  storeyQueryValue,
} from './performance-policy.js'

/**
 * 几何分页大小。
 *
 * v2 契约 `limit` 最大 512：一页最多 512 个 chunk 合并成一份 buffer，页数从
 * "32031 个 chunk" 降到约 63 页（148 MB 模型）。旧 v1 服务端同样接受 512
 * （`bio-plugin-ifc/src/http.ts` 的 `limit` 上限），所以两条路径共用一个值。
 */
export const GEOMETRY_PAGE_LIMIT = 512

/**
 * 按属性着色每次请求的属性值页大小。
 *
 * 宿主 `/api/ifc/property-values` 的上限是 1000；取 500 让单次响应更小，
 * 24k 构件约 48 次顺序请求，既不会把整模型属性塞进内存，也不会退化成上万次
 * 逐构件请求。
 */
export const PROPERTY_VALUES_PAGE_LIMIT = 500

/**
 * 按属性着色的构件数上限（硬边界）。
 *
 * 着色必须给每个构件保留一份颜色映射；超过上限时明确报错并保持原来的着色，
 * 而不是无限拉取后把浏览器内存拖垮。24k 构件的 148 MB 模型远低于这个值。
 */
export const MAX_PROPERTY_COLOR_ELEMENTS = 100_000

/** 按楼层惰性拉取的重试节奏（毫秒）：有进展时用基值，连续空页时退避到上限。 */
const DEFAULT_GEOMETRY_RETRY_MS = 120
const MAX_GEOMETRY_RETRY_MS = 1200

/** v2 空页但 pending 时的重试次数上限：服务端还在三角化时不要空转请求。 */
const PENDING_EMPTY_RETRIES = 3

/** 初始状态（未 attach）。 */
export function createInitialState() {
  return {
    status: 'idle',
    error: null,
    /** 链接 id（`lnk-N`）；会话状态按链接隔离的键。 */
    linkId: null,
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
      /**
       * 几何加载模式（M2 大模型策略）：
       *  - `'lazy'`：按楼层（`?storey=`）惰性拉取，页面按层驻留/LRU 释放；
       *  - `'legacy'`：旧服务端 BIFC1，整模型一次拉完（兼容路径）；
       *  - `null`：尚未拿到第一个几何页。
       */
      mode: null,
      /** 当前有驻留页且已完整拉完的楼层桶（空楼层不占名额）。 */
      loadedStoreys: [],
      /** 有部分 data、仍在等后台三角化/重试的楼层桶。 */
      pendingStoreys: [],
      /** 因 LRU 被释放、重新显示时需要再次拉取的楼层桶。 */
      evictedStoreys: [],
      /** 三角预算与当前驻留页的源三角形总数（超限 → degraded）。 */
      budget: DEFAULT_TRIANGLE_BUDGET,
      sourceTriangles: 0,
      degraded: false,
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
    /** 按属性着色可选属性目录（distinct 属性集/属性名 + 覆盖数）。 */
    propertyCatalog: null,
    propertyCatalogLoading: false,
    propertyCatalogError: null,
    /**
     * 当前按属性着色状态；null = 默认按 IFC 类型着色。
     * 形状 `{propertySet, propertyName, colors: Map<elementId, [r,g,b]>, counts}`。
     * `colors` 只在客户端保存每个构件的最终颜色，不保留原始属性值。
     */
    colorByProperty: null,
    colorByPropertyLoading: false,
    colorByPropertyError: null,
    hiddenStoreys: new Set(),
    /**
     * 逐构件隐藏（「隐藏选中」）。楼层过滤/隔离是"范围"状态，这个是
     * "这个构件现在别显示"；两者独立，恢复统一走「显示全部」。
     */
    hiddenElements: new Set(),
    soloStoreyId: null,
    isolatedId: null,
    collapsed: new Set(),
    revision: 0,
  }
}

function defaultNotify() {}

/**
 * 创建链接会话 store。
 *
 * @param {{
 *   link: { id: string, path: string, displayName: string, discipline?: string,
 *           summary?: object, diagnostics?: object[], size?: number, mtimeMs?: number },
 *   client: ReturnType<import('./bim-api.js').createIfcClient>,
 *   notify?: (message: string, kind?: string) => void,
 *   geometryGate?: { acquire: () => Promise<() => void> },
 * }} options
 *   `client` 必须已绑定链接（`createIfcClient({ link })`）；`geometryGate`
 *   是项目级串行闸门（多链接几何不并发三角化）。
 */
export function createBimStore(options = {}) {
  const client = options.client
  if (client === null || typeof client !== 'object') {
    throw new Error(t("bim.bio-plugin-bim-a-link-session-needs-an-ifc"))
  }
  const notify = options.notify ?? defaultNotify
  const geometryGate = options.geometryGate ?? null
  /** 不可见楼层的缓存上限（层）；超过后按 LRU 释放。 */
  const maxCachedStoreys = normalizeMaxCachedStoreys(
    options.maxCachedStoreys ?? options.geometryStoreyCacheLimit,
  )
  /** 三角预算（源三角形）；超限时 provider 降级为包围盒，这里如实报告。 */
  const triangleBudget = normalizeTriangleBudget(options.triangleBudget)
  const retryBaseMs = Number.isFinite(options.geometryRetryDelayMs)
    ? Math.max(0, Number(options.geometryRetryDelayMs))
    : DEFAULT_GEOMETRY_RETRY_MS
  const retryMaxMs = Math.max(
    retryBaseMs,
    Number.isFinite(options.geometryRetryMaxDelayMs)
      ? Math.max(0, Number(options.geometryRetryMaxDelayMs))
      : MAX_GEOMETRY_RETRY_MS,
  )
  const listeners = new Set()

  let state = createInitialState()
  /** attach/detach 的序号：迟到的旧响应不得覆盖新状态。 */
  let openSeq = 0
  /** 属性目录请求序号：attach/detach 或重试后，迟到的旧目录不再写入。 */
  let catalogSeq = 0
  /** 属性着色请求序号：新的应用/清除会取消在途的属性值分页。 */
  let colorSeq = 0
  /** 同一条链接的目录请求去重（对话框链接切换/重复打开不重复请求）。 */
  let catalogPromise = null
  /** 当前空间树下的楼层桶（含 `''` 无楼层桶），保持 summary 顺序。 */
  let storeyKeys = []
  /** 每个楼层桶的拉取进度：`{ status, offset, total }`。 */
  let storeyRuntime = new Map()
  /** 每个楼层桶的取消 token；LRU/隐藏时递增，使迟到的页失效。 */
  let storeyTokens = new Map()
  /** 被 LRU 释放过的楼层桶（用于诊断/测试观察）。 */
  let evictedKeys = new Set()
  /** 楼层桶 LRU 时钟。 */
  let lruClock = 0
  let storeyLastUsed = new Map()
  /** 惰性拉取泵：同一时间只跑一个，跨链接由 geometryGate 串行。 */
  let pumpRunning = false
  let pumpQueued = false
  let pumpRetryDelay = retryBaseMs
  /** 首次响应探测到的格式；`'legacy'` 后不再走按层拉取。 */
  let geometryMode = null
  /** 旧服务端第一次按层请求返回的 BIFC1 页，转交兼容路径避免重复请求。 */
  let legacyFirstPage = null
  let disposed = false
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

  function handleAttachError(error, seq) {
    if (seq !== openSeq) return null
    const info = errorOf(error)
    // 已经有树时不要把界面切成错误态：旧模型还能看，错误用提示条说明。
    set({ status: state.tree === null ? 'error' : 'open', error: info })
    notify(info.message, 'error')
    return info
  }

  /**
   * 绑定（打开）一个宿主链接：读 summary + 树，几何异步分页。
   *
   * 宿主在 `POST /api/ifc/links` 时已经打开过一次会话并回填 summary；这里
   * 直接复用，不再发 `/open`，也不需要 sessionId。
   *
   * @param {object} link 链接记录（`IfcLinkRecord` 子集）
   * @returns {Promise<object|null>} 空间树；失败返回 null
   */
  async function attach(link) {
    if (link === null || typeof link !== 'object' || typeof link.id !== 'string' || link.id === '') {
      notify(t("bim.the-link-record-has-no-id-and-cannot-be-opened"), 'error')
      return null
    }
    const seq = ++openSeq
    catalogSeq += 1
    colorSeq += 1
    catalogPromise = null
    set({
      status: 'opening',
      error: null,
      linkId: link.id,
      name: typeof link.displayName === 'string' && link.displayName !== ''
        ? link.displayName
        : typeof link.path === 'string'
          ? link.path
          : null,
      summary: link.summary ?? null,
      diagnostics: Array.isArray(link.diagnostics) ? link.diagnostics : [],
      source: {
        kind: 'link',
        linkId: link.id,
        path: typeof link.path === 'string' ? link.path : '',
        name: typeof link.displayName === 'string' ? link.displayName : '',
        ...(Number.isFinite(link.size) ? { bytes: link.size } : {}),
      },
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
        mode: null,
        loadedStoreys: [],
        pendingStoreys: [],
        evictedStoreys: [],
        budget: triangleBudget,
        sourceTriangles: 0,
        degraded: false,
      },
      selectedIds: [],
      selectedId: null,
      selectedElement: null,
      selectedElements: [],
      propertySets: [],
      propertiesLoading: false,
      propertiesError: null,
      propertyCatalog: null,
      propertyCatalogLoading: false,
      propertyCatalogError: null,
      colorByProperty: null,
      colorByPropertyLoading: false,
      colorByPropertyError: null,
      hiddenStoreys: new Set(),
      hiddenElements: new Set(),
      soloStoreyId: null,
      isolatedId: null,
      collapsed: new Set(),
    })

    let treePayload
    try {
      treePayload = await client.tree()
    } catch (error) {
      // 树都没拿到：几何也不会开始，别让状态条永远停在"几何加载中"。
      setGeometry({ loading: false })
      handleAttachError(error, seq)
      return null
    }
    if (seq !== openSeq) return null
    const tree = treePayload?.tree ?? null
    const index = tree === null ? null : buildSpatialIndex(tree)
    // 默认只展开到楼层：构件/装配节点收起，首屏行数从数万降到"楼层数 + 3"。
    // 这是**初始**集合；之后用户点开的折叠状态由 toggleCollapsed 维护，不再重置。
    const collapsed = tree === null ? new Set() : defaultCollapsedIds(tree)
    set({ status: 'open', tree, index, collapsed })
    // 不 await：树先显示，几何分页到达后 store 再通知视口。
    void loadGeometry(seq)
    return tree
  }

  /** 丢弃本地状态（宿主会话已由项目 store 的 DELETE 关闭）。 */
  function detach() {
    openSeq += 1
    catalogSeq += 1
    colorSeq += 1
    catalogPromise = null
    storeyKeys = []
    storeyRuntime = new Map()
    storeyTokens = new Map()
    evictedKeys = new Set()
    storeyLastUsed = new Map()
    pumpQueued = false
    pumpRetryDelay = retryBaseMs
    geometryMode = null
    legacyFirstPage = null
    const next = createInitialState()
    next.revision = state.revision + 1
    state = next
    emit()
  }

  /**
   * 拉几何（M2 大模型策略：按楼层惰性拉取 + LRU；旧服务端 BIFC1 仍整模型
   * 拉一次）。
   *
   * ## 为什么按楼层拆请求
   *
   * 50 MB 模型整份几何常驻显存会顶到上限；ADR-0058 §6 要求按楼层懒加载、
   * 释放不可见楼层。服务端 `/api/ifc/geometry?storey=<id>`（`none` = 无楼层）
   * 把分页窗口落在过滤后的 chunk 序列上，所以每个楼层桶都可以独立
   * `offset/limit` 翻页；尚未显示的楼层不会把数据传输/解码/显存都拉满。
   *
   * ## 页面生命周期
   *
   *  - 当前可见楼层始终驻留；不可见楼层只保留最近 `maxCachedStoreys` 层
   *    （LRU），超过就释放其页对象，provider 随 pages 对账释放 GPU 几何；
   *  - 重新显示被释放的楼层会从 offset=0 重新拉取；
   *  - 三角预算只做**报告**（`geometry.degraded`）；实际降级由 provider 把
   *    页换成包围盒，二者用同一份源三角形计数，不会出现"状态说降级了、
   *    画面还是全量三角形"。
   *
   * ## 兼容
   *
   * 首次按层请求若收到 BIFC1（旧服务端忽略 storey 参数），自动退回旧的
   * 整模型分页循环，不破坏 M1 行为；BIFC2 服务端则全程按层。
   */
  async function loadGeometry(seq) {
    storeyKeys = collectStoreyKeys(state.summary, state.index, state.tree)
    storeyRuntime = new Map()
    storeyTokens = new Map()
    evictedKeys = new Set()
    storeyLastUsed = new Map()
    lruClock = 0
    pumpRetryDelay = retryBaseMs
    geometryMode = null
    legacyFirstPage = null
    set({
      pages: [],
      chunks: [],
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
        mode: null,
        loadedStoreys: [],
        pendingStoreys: [],
        evictedStoreys: [],
        budget: triangleBudget,
        sourceTriangles: 0,
        degraded: false,
      },
    })
    ensureGeometryPump(seq)
  }

  // ── 按楼层惰性拉取（M2） ──────────────────────────────────

  function collectStoreyKeys(summary, index, tree) {
    const keys = []
    const seen = new Set()
    const add = (value) => {
      if (typeof value !== 'string' || value === '' || seen.has(value)) return
      seen.add(value)
      keys.push(value)
    }
    const storeys = summary?.storeys
    if (Array.isArray(storeys)) {
      for (const storey of storeys) add(storey?.id)
    }
    const elements = index?.elements
    if (elements instanceof Map) {
      for (const element of elements.values()) add(element?.storeyId)
    }
    const visit = (node) => {
      if (node === null || typeof node !== 'object') return
      if (node.kind === 'storey') add(typeof node.id === 'string' ? node.id : String(node.id ?? ''))
      if (Array.isArray(node.children)) for (const child of node.children) visit(child)
    }
    visit(tree)
    // 无楼层桶永远存在：空间树之外的构件在既有语义里也是"可见"的，
    // 不能因为按层拉取就把它们丢掉。
    keys.push(UNASSIGNED_STOREY_KEY)
    return keys
  }

  function storeyIsVisible(key, view) {
    if (key === UNASSIGNED_STOREY_KEY) return true
    if (view?.hiddenStoreys instanceof Set && view.hiddenStoreys.has(key)) return false
    if (typeof view?.soloStoreyId === 'string' && view.soloStoreyId !== '' && view.soloStoreyId !== key) {
      return false
    }
    if (typeof view?.isolatedId === 'string' && view.isolatedId !== '') {
      const element = elementOf(view.isolatedId)
      const storey = element?.storeyId
      if (typeof storey === 'string' && storey !== '') return storey === key
      // 隔离无楼层构件时只保留无楼层桶（上面已处理），其余楼层不可见。
      return false
    }
    return true
  }

  function pageChunkCount(pages) {
    let count = 0
    for (const page of pages) count += Array.isArray(page?.chunks) ? page.chunks.length : 0
    return count
  }

  function pageSourceTriangles(pages) {
    let count = 0
    for (const page of pages) {
      const indices = page?.indices
      if (indices !== undefined && indices !== null) count += indices.length / 3
    }
    return count
  }

  function touchStorey(key) {
    lruClock += 1
    storeyLastUsed.set(key, lruClock)
  }

  function runtimeLists() {
    const loaded = []
    const pending = []
    for (const [key, runtime] of storeyRuntime) {
      if (runtime.status === 'loaded' && runtime.offset > 0) loaded.push(key)
      else if (runtime.status === 'partial' || runtime.status === 'loading') pending.push(key)
    }
    return { loaded, pending }
  }

  /**
   * 几何状态提交：pages 与 geometry 一起更新，并由同一份 page 数据推导
   * 源三角形计数/降级标记，避免状态条和 provider 各算各的。
   */
  function commitGeometry(nextPages, patch = {}) {
    const pages = nextPages === undefined ? state.pages : nextPages
    const lists = runtimeLists()
    const sourceTriangles = pageSourceTriangles(pages)
    const loadedChunks = pageChunkCount(pages)
    set({
      ...(nextPages === undefined ? {} : { pages }),
      geometry: {
        ...state.geometry,
        ...patch,
        mode: geometryMode,
        loadedStoreys: lists.loaded,
        pendingStoreys: lists.pending,
        evictedStoreys: [...evictedKeys],
        budget: triangleBudget,
        loadedChunks,
        loadedPages: pages.length,
        sourceTriangles,
        degraded: sourceTriangles > triangleBudget,
      },
    })
  }

  /** 当前可见楼层桶（顺序沿用 summary/树顺序）。 */
  function wantedStoreyKeys() {
    const view = getView()
    return storeyKeys.filter((key) => storeyIsVisible(key, view))
  }

  /**
   * 选中构件所在的楼层桶：LRU 永不释放这些层的几何。
   *
   * 可见性过滤已经让可见的选中构件天然驻留；这里额外保护"被楼层隐藏但
   * 仍处于选中态"的层，避免取消选择/重新显示后高亮与缩放到选择找不到几何。
   */
  function selectedStoreyKeys() {
    const keys = new Set()
    for (const id of state.selectedIds) {
      const element = state.index?.elements?.get(id)
      const storeyId = element?.storeyId
      if (typeof storeyId === 'string' && storeyId !== '') keys.add(storeyId)
    }
    return keys
  }

  /**
   * 取消不可见楼层的在途请求，并按 LRU 释放多余楼层。
   *
   * 可见楼层的几何永不释放（否则画面立刻缺块）；上限只约束**不可见**楼层。
   */
  function evictInactiveStoreys(wantedKeys) {
    const wanted = new Set(wantedKeys)
    const protectedKeys = selectedStoreyKeys()
    let changed = false
    for (const key of storeyKeys) {
      if (wanted.has(key)) {
        touchStorey(key)
        continue
      }
      const runtime = storeyRuntime.get(key)
      if (runtime === undefined) continue
      if (runtime.status === 'loading') {
        storeyTokens.set(key, (storeyTokens.get(key) ?? 0) + 1)
        runtime.status = runtime.offset > 0 ? 'partial' : 'idle'
        changed = true
      }
      if (runtime.offset === 0) {
        storeyTokens.set(key, (storeyTokens.get(key) ?? 0) + 1)
        storeyRuntime.delete(key)
        changed = true
      }
    }
    const inactive = [...storeyRuntime.entries()].filter(
      ([key, runtime]) => !wanted.has(key) && !protectedKeys.has(key) && runtime.offset > 0,
    )
    let nextPages = state.pages
    if (inactive.length > maxCachedStoreys) {
      inactive.sort(
        (left, right) =>
          (storeyLastUsed.get(left[0]) ?? 0) - (storeyLastUsed.get(right[0]) ?? 0),
      )
      const drop = new Set(inactive.slice(0, inactive.length - maxCachedStoreys).map(([key]) => key))
      for (const key of drop) {
        storeyTokens.set(key, (storeyTokens.get(key) ?? 0) + 1)
        storeyRuntime.delete(key)
        evictedKeys.add(key)
      }
      nextPages = state.pages.filter((page) => !drop.has(page?.bimStoreyId))
      changed = true
    }
    if (changed) commitGeometry(nextPages, {})
  }

  function ensureGeometryPump(seq) {
    if (seq !== openSeq || disposed) return
    if (geometryMode === 'legacy') return
    if (pumpRunning) {
      pumpQueued = true
      return
    }
    void runGeometryPump(seq)
  }

  function sleep(ms) {
    return new Promise((resolve) => setTimeout(resolve, Math.max(0, ms)))
  }

  async function runGeometryPump(seq) {
    pumpRunning = true
    try {
      while (seq === openSeq) {
        pumpQueued = false
        const wanted = wantedStoreyKeys()
        evictInactiveStoreys(wanted)
        const work = wanted.filter((key) => {
          const runtime = storeyRuntime.get(key)
          return runtime === undefined || runtime.status !== 'loaded'
        })
        if (work.length === 0) {
          commitGeometry(undefined, { loading: false, pending: false })
          break
        }
        let legacy = false
        let progressed = false
        const release = geometryGate === null ? null : await geometryGate.acquire()
        try {
          if (seq !== openSeq) break
          commitGeometry(undefined, { loading: true, error: null })
          for (const key of work) {
            if (seq !== openSeq) break
            if (!storeyIsVisible(key, getView())) continue
            const result = await loadStorey(key, seq)
            if (result === 'legacy') {
              legacy = true
              break
            }
            if (result === 'progressed') progressed = true
          }
          if (seq !== openSeq) break
          if (legacy) {
            const firstPage = legacyFirstPage
            legacyFirstPage = null
            await loadLegacy(seq, firstPage)
            break
          }
        } finally {
          release?.()
        }
        if (seq !== openSeq) break
        const wantedNow = wantedStoreyKeys()
        const anyPartial = wantedNow.some((key) => storeyRuntime.get(key)?.status === 'partial')
        const anyWork = wantedNow.some((key) => {
          const runtime = storeyRuntime.get(key)
          return runtime === undefined || runtime.status !== 'loaded'
        })
        if (anyPartial) {
          pumpRetryDelay = progressed
            ? retryBaseMs
            : Math.min(retryMaxMs, Math.max(retryBaseMs, pumpRetryDelay * 2))
          await sleep(pumpRetryDelay)
          continue
        }
        if (!anyWork) {
          commitGeometry(undefined, { loading: false, pending: false })
          break
        }
        // 视图变化带来了新的可见楼层：下一轮继续（不睡）。
      }
    } catch (error) {
      if (seq === openSeq) {
        const info = errorOf(error)
        setGeometry({ loading: false, error: info })
        notify(t("bim.geometry-load-failed-0", { 0: info.message }), 'error')
      }
    } finally {
      pumpRunning = false
      if (pumpQueued) {
        pumpQueued = false
        ensureGeometryPump(openSeq)
      }
    }
  }

  /**
   * 拉一个楼层桶直到"当前可得的都拿完"。
   *
   * 返回 `progressed`（这轮有 chunk 到达）/ `partial`（服务端还在三角化）/
   * `cancelled`（楼层被隐藏/释放或会话换代）/ `legacy`（旧服务端，转兼容路径）。
   */
  async function loadStorey(key, seq) {
    const token = (storeyTokens.get(key) ?? 0) + 1
    storeyTokens.set(key, token)
    let runtime = storeyRuntime.get(key)
    if (runtime === undefined) {
      runtime = { status: 'idle', offset: 0, total: 0 }
      storeyRuntime.set(key, runtime)
    }
    runtime.status = 'loading'
    evictedKeys.delete(key)
    touchStorey(key)
    commitGeometry(undefined, { loading: true })
    const current = () =>
      seq === openSeq && storeyTokens.get(key) === token && storeyIsVisible(key, getView())
    const cancel = () => {
      if (storeyRuntime.get(key) !== runtime) return 'cancelled'
      if (storeyTokens.get(key) === token) {
        storeyTokens.set(key, token + 1)
      }
      if (runtime.offset > 0) runtime.status = 'partial'
      else storeyRuntime.delete(key)
      commitGeometry(undefined, {})
      return 'cancelled'
    }
    let progressed = false
    let guard = 0
    for (;;) {
      if (!current()) return cancel()
      guard += 1
      if (guard > 10000) {
        throw new Error(t("bim.geometry-paging-for-storey-0-exceeded-10000", { 0: key === UNASSIGNED_STOREY_KEY ? 'none' : key }))
      }
      const page = await client.geometry(runtime.offset, GEOMETRY_PAGE_LIMIT, {
        merge: true,
        normals: false,
        storey: storeyQueryValue(key),
      })
      if (!current()) return cancel()
      if (page?.format !== 'BIFC2') {
        if (geometryMode === null) {
          geometryMode = 'legacy'
          legacyFirstPage = page
          return 'legacy'
        }
        throw new Error(t("bim.the-geometry-page-format-changed-from-bifc2-to"))
      }
      geometryMode = 'lazy'
      const pageChunks = Array.isArray(page.chunks) ? page.chunks : []
      const meta = page.meta ?? {}
      const total = Number.isFinite(meta.total) ? Number(meta.total) : runtime.offset + pageChunks.length
      const pending = meta.pending === true
      const nextOffset = runtime.offset + pageChunks.length
      runtime.offset = nextOffset
      runtime.total = Math.max(total, nextOffset)
      const tagged = {
        ...page,
        bimStoreyId: key,
        ...(key === UNASSIGNED_STOREY_KEY
          ? {}
          : { meta: { ...meta, storeyId: key } }),
      }
      const nextPages = pageChunks.length > 0 ? [...state.pages, tagged] : state.pages
      if (pageChunks.length > 0) progressed = true
      const patch = {
        loading: true,
        format: 'BIFC2',
        pending,
        totalChunks: Math.max(state.geometry.totalChunks, nextOffset),
        generated: Boolean(meta.generated ?? state.geometry.generated),
        elapsedMs: meta.elapsedMs ?? state.geometry.elapsedMs ?? null,
        stats: meta.stats ?? state.geometry.stats,
        error: null,
      }
      if (pageChunks.length === 0) {
        runtime.status = pending ? 'partial' : 'loaded'
        commitGeometry(nextPages, patch)
        break
      }
      if (!pending && nextOffset >= runtime.total) {
        runtime.status = 'loaded'
        commitGeometry(nextPages, patch)
        break
      }
      commitGeometry(nextPages, patch)
    }
    return progressed ? 'progressed' : 'partial'
  }

  /**
   * 旧服务端 BIFC1 兼容路径：等后台三角化完成 + 整模型分页，行为与 M1 一致。
   * 由泵持有 `geometryGate` 时调用，调用方负责释放。
   */
  async function loadLegacy(seq, firstPage = null) {
    storeyRuntime = new Map()
    storeyKeys = []
    evictedKeys = new Set()
    set({ pages: [], chunks: [] })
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
      mode: null,
      loadedStoreys: [],
      pendingStoreys: [],
      evictedStoreys: [],
      budget: triangleBudget,
      sourceTriangles: 0,
      degraded: false,
    })
    const pages = []
    const collectedChunks = []
    let offset = 0
    let firstMeta = null
    let format = null
    let guard = 0
    let pendingEmptyRetries = 0
    let provided = firstPage
    for (;;) {
      guard += 1
      if (guard > 10000) {
        throw new Error(t("bim.geometry-paging-exceeded-10000-pages-and-was"))
      }
      const page = provided ?? await client.geometry(offset, GEOMETRY_PAGE_LIMIT, { merge: true, normals: false })
      provided = null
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
          pendingEmptyRetries += 1
          if (!pending || pendingEmptyRetries > PENDING_EMPTY_RETRIES) break
          await new Promise((resolve) => setTimeout(resolve, 0))
          continue
        }
        pendingEmptyRetries = 0
        continue
      }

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
        ...state.geometry,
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
        mode: 'legacy',
        loadedStoreys: [],
        pendingStoreys: [],
        evictedStoreys: [],
        sourceTriangles: pageSourceTriangles(format === 'BIFC2' ? pages : []),
      },
    })
  }

  /** 视图（隐藏/隔离/楼层单选）变化后触发几何驻留对账。 */
  function scheduleGeometrySync() {
    if (state.status !== 'open' || state.index === null) return
    if (geometryMode === 'legacy') return
    if (storeyKeys.length === 0) return
    ensureGeometryPump(openSeq)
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
    // 选中楼层受 LRU 保护：选择变化后重新对账（取消选中可释放不多余的缓存）。
    scheduleGeometrySync()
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
      notify(t("bim.failed-to-read-element-properties-0", { 0: info.message }), 'error')
    }
  }

  /**
   * 读取并缓存属性目录（按属性着色的属性集/属性名选择器数据源）。
   *
   * 目录只包含 distinct 的 `(属性集, 属性名)` + 覆盖构件数，不含逐构件属性；
   * 同一链接会话内只请求一次。并发调用复用同一个在途请求，attach/detach
   * 会递增序号使迟到响应作废。
   *
   * @returns {Promise<{entries: Array<{propertySet:string,propertyName:string,elementCount:number}>,
   *   totalElements:number, indexReady:boolean, elapsedMs:number|null}>}
   */
  async function loadPropertyCatalog() {
    if (state.propertyCatalog !== null) return state.propertyCatalog
    if (typeof client.propertyCatalog !== 'function') {
      const message = t("bim.this-host-does-not-support-coloring-by-property")
      const error = { code: 'property-catalog-unavailable', message }
      set({ propertyCatalogLoading: false, propertyCatalogError: error })
      throw Object.assign(new Error(message), { code: error.code })
    }
    if (catalogPromise !== null) return catalogPromise
    const seq = catalogSeq
    set({ propertyCatalogLoading: true, propertyCatalogError: null })
    const request = (async () => {
      try {
        const payload = await client.propertyCatalog()
        if (seq !== catalogSeq) {
          throw Object.assign(new Error(t("bim.the-ifc-link-session-has-changed")), {
            code: 'property-catalog-superseded',
          })
        }
        if (!Array.isArray(payload?.entries)) {
          throw Object.assign(new Error(t("bim.the-server-returned-a-malformed-property-catalog")), {
            code: 'property-catalog-invalid',
          })
        }
        const entries = []
        for (const item of payload.entries) {
          if (item === null || typeof item !== 'object') continue
          if (typeof item.propertySet !== 'string' || item.propertySet === '') continue
          if (typeof item.propertyName !== 'string' || item.propertyName === '') continue
          const count = Number.isFinite(item.elementCount)
            ? Math.max(0, Math.trunc(item.elementCount))
            : 0
          entries.push({
            propertySet: item.propertySet,
            propertyName: item.propertyName,
            elementCount: count,
          })
        }
        const catalog = {
          entries,
          totalElements: Number.isFinite(payload.totalElements)
            ? Math.max(0, Math.trunc(payload.totalElements))
            : 0,
          indexReady: payload.indexReady === true,
          elapsedMs: Number.isFinite(payload.elapsedMs) ? payload.elapsedMs : null,
        }
        set({ propertyCatalog: catalog, propertyCatalogLoading: false, propertyCatalogError: null })
        return catalog
      } catch (error) {
        const info = errorOf(error)
        if (seq === catalogSeq) {
          set({ propertyCatalogLoading: false, propertyCatalogError: info })
        }
        throw error instanceof Error ? error : Object.assign(new Error(info.message), { code: info.code })
      }
    })()
    catalogPromise = request
    try {
      return await request
    } finally {
      if (catalogPromise === request) catalogPromise = null
    }
  }

  /**
   * 按属性着色（`(属性集, 属性名)`）并拉取全模型该属性的值。
   *
   * 读取策略：
   *  - 先按 `PROPERTY_VALUES_PAGE_LIMIT` 顺序翻页（服务端单页上限 1000）；
   *  - 每个构件立即用纯逻辑 `propertyColorForValues()` 归并成**一个颜色**，
   *    原始属性字符串用完即丢；状态只保留颜色映射与计数，内存与构件数同阶；
   *  - 超过 `MAX_PROPERTY_COLOR_ELEMENTS` 直接拒绝，不开始无界拉取；
   *  - 失败/取消时保留上一次成功着色，只有完整成功才替换。
   *
   * 缺失/空值用中性色，值不唯一用警示色并计数——规则在 `@building-in-one/bio-bim-view` 里，M3
   * 的 `bim.color_by_property` 工具与 UI 共用同一份实现。
   *
   * @param {{propertySet:string, propertyName:string}} rule
   * @returns {Promise<{ok:true, rule:{propertySet:string,propertyName:string},
   *   counts:object, linkId:string|null}|{ok:false, error:{code:string,message:string}}>}
   */
  async function applyPropertyColor(rule) {
    const normalized = normalizePropertyColorRule(rule)
    if (normalized === null) {
      const error = {
        code: 'property-color-rule-invalid',
        message: t("bim.coloring-by-property-needs-both-a-property-set"),
      }
      set({ colorByPropertyError: error })
      return { ok: false, error }
    }
    if (typeof client.propertyValues !== 'function') {
      const error = {
        code: 'property-values-unavailable',
        message: t("bim.this-host-does-not-support-coloring-by-property-2"),
      }
      set({ colorByPropertyError: error })
      return { ok: false, error }
    }
    // 目录若已知道模型构件数，先做上限判断，连第一页属性值都不用发。
    if (
      state.propertyCatalog !== null &&
      state.propertyCatalog.totalElements > MAX_PROPERTY_COLOR_ELEMENTS
    ) {
      const error = {
        code: 'property-colors-too-many-elements',
        message:
          t("bim.the-model-has-0-elements-above-the-coloring-by", { 0: state.propertyCatalog.totalElements }) +
          t("bim.0-filter-or-clip-the-model-first-or-color-by", { 0: MAX_PROPERTY_COLOR_ELEMENTS }),
      }
      set({ colorByPropertyError: error })
      return { ok: false, error }
    }
    const seq = ++colorSeq
    set({ colorByPropertyLoading: true, colorByPropertyError: null })
    try {
      const colors = new Map()
      const counts = { total: 0, value: 0, missing: 0, empty: 0, conflict: 0 }
      let offset = 0
      let total = null
      let seen = 0
      let firstPage = null
      let guard = 0
      for (;;) {
        guard += 1
        if (guard > 10_000) {
          throw Object.assign(new Error(t("bim.property-value-paging-exceeded-10000-pages-and")), {
            code: 'property-values-pagination-limit',
          })
        }
        const page = await client.propertyValues({
          propertySet: normalized.propertySet,
          propertyName: normalized.propertyName,
          offset,
          limit: PROPERTY_VALUES_PAGE_LIMIT,
        })
        if (seq !== colorSeq) {
          return {
            ok: false,
            error: { code: 'cancelled', message: t("bim.the-coloring-by-property-request-was-superseded") },
          }
        }
        if (page === null || typeof page !== 'object') {
          throw Object.assign(new Error(t("bim.the-server-returned-a-malformed-property-value")), {
            code: 'property-values-invalid',
          })
        }
        const pageTotal = Number.isFinite(page.total) ? Math.max(0, Math.trunc(page.total)) : null
        if (pageTotal === null) {
          throw Object.assign(new Error(t("bim.the-server-s-property-value-response-is-missing")), {
            code: 'property-values-invalid',
          })
        }
        if (total === null) {
          total = pageTotal
          firstPage = page
          if (total > MAX_PROPERTY_COLOR_ELEMENTS) {
            throw Object.assign(
              new Error(
                t("bim.the-model-has-0-elements-above-the-coloring-by", { 0: total }) +
                  t("bim.0-filter-or-clip-the-model-first-or-color-by", { 0: MAX_PROPERTY_COLOR_ELEMENTS }),
              ),
              { code: 'property-colors-too-many-elements' },
            )
          }
          counts.total = total
        } else if (pageTotal !== total) {
          throw Object.assign(
            new Error(t("bim.the-total-element-count-changed-during-property", { 0: total, 1: pageTotal })),
            { code: 'property-values-total-changed' },
          )
        }
        const entries = Array.isArray(page.entries) ? page.entries : []
        for (const entry of entries) {
          if (entry === null || typeof entry !== 'object') continue
          const elementId = typeof entry.elementId === 'string' ? entry.elementId : ''
          if (elementId === '' || colors.has(elementId)) continue
          const result = propertyColorForValues(
            Array.isArray(entry.values) ? entry.values : [],
          )
          colors.set(elementId, result.color)
          counts[result.status] += 1
          seen += 1
        }
        if (total === 0) break
        const pageOffset =
          Number.isFinite(page.offset) && page.offset >= 0 ? Math.trunc(page.offset) : offset
        const pageLimit = Number.isFinite(page.limit) && page.limit > 0
          ? Math.trunc(page.limit)
          : 0
        const step = pageLimit > 0 ? pageLimit : entries.length
        const nextOffset = pageOffset + step
        if (step <= 0 || nextOffset <= offset) {
          throw Object.assign(new Error(t("bim.property-value-paging-made-no-progress-and-was")), {
            code: 'property-values-stalled',
          })
        }
        offset = nextOffset
        if (offset >= total) break
      }
      if (total === null) total = 0
      if (seq !== colorSeq) {
        return {
          ok: false,
          error: { code: 'cancelled', message: t("bim.the-coloring-by-property-request-was-superseded") },
        }
      }
      const finalCounts = {
        total,
        value: counts.value,
        // 服务端每页都返回缺失条目；若某种原因少返回，未返回的构件按缺失处理
        //（provider 对颜色映射里没有的构件也用未着色），计数与覆盖保持一致。
        missing: counts.missing + Math.max(0, total - seen),
        empty: counts.empty,
        conflict: counts.conflict,
      }
      const mode = {
        propertySet: normalized.propertySet,
        propertyName: normalized.propertyName,
        colors,
        counts: finalCounts,
        indexReady: firstPage?.indexReady === true,
      }
      set({
        colorByProperty: mode,
        colorByPropertyLoading: false,
        colorByPropertyError: null,
      })
      return {
        ok: true,
        rule: { propertySet: normalized.propertySet, propertyName: normalized.propertyName },
        counts: finalCounts,
        linkId: state.linkId,
      }
    } catch (error) {
      if (seq !== colorSeq) {
        return {
          ok: false,
          error: { code: 'cancelled', message: t("bim.the-coloring-by-property-request-was-superseded") },
        }
      }
      const info = errorOf(error)
      set({ colorByPropertyLoading: false, colorByPropertyError: info })
      return { ok: false, error: info }
    }
  }

  /**
   * 清除按属性着色（恢复默认按 IFC 类型着色），并取消在途的属性值读取。
   *
   * @returns {boolean} 之前是否有按属性着色规则/在途请求
   */
  function clearPropertyColor() {
    const changed =
      state.colorByProperty !== null ||
      state.colorByPropertyLoading ||
      state.colorByPropertyError !== null
    colorSeq += 1
    set({ colorByProperty: null, colorByPropertyLoading: false, colorByPropertyError: null })
    return changed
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
    scheduleGeometrySync()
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
    scheduleGeometrySync()
  }

  function setStoreyHidden(id, hidden) {
    if (typeof id !== 'string' || id === '') return
    const next = new Set(state.hiddenStoreys)
    if (hidden) next.add(id)
    else next.delete(id)
    set({ hiddenStoreys: next })
    scheduleGeometrySync()
  }

  /** 恢复项目文档里的楼层过滤（打开项目时用；未知楼层 id 直接忽略）。 */
  function restoreStoreyFilter(filter = {}) {
    const source = filter !== null && typeof filter === 'object' ? filter : {}
    const hidden = new Set()
    for (const id of Array.isArray(source.hiddenStoreys) ? source.hiddenStoreys : []) {
      if (typeof id === 'string' && id !== '') hidden.add(id)
    }
    const solo = typeof source.soloStoreyId === 'string' && source.soloStoreyId !== ''
      ? source.soloStoreyId
      : null
    set({ hiddenStoreys: hidden, soloStoreyId: solo })
    scheduleGeometrySync()
  }

  function setSoloStorey(id) {
    // 'all' 是功能区下拉的"全部楼层"值；store 内部用 null 表示不过滤。
    const next = typeof id === 'string' && id !== '' && id !== 'all' ? id : null
    set({ soloStoreyId: next })
    scheduleGeometrySync()
  }

  /** 恢复项目文档里的隔离构件；索引里没有这个构件就忽略（不显示空场景）。 */
  function setIsolatedElement(id) {
    const next = typeof id === 'string' && id !== '' && elementOf(id) !== null ? id : null
    set({ isolatedId: next })
    scheduleGeometrySync()
  }

  function isolateSelected() {
    if (state.selectedId === null) {
      notify(t("bim.select-an-element-in-the-model-tree-first-then"), 'warn')
      return false
    }
    set({ isolatedId: state.selectedId })
    scheduleGeometrySync()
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
      notify(t("bim.select-an-element-in-the-model-tree-first-then-2"), 'warn')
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
      notify(t("bim.the-selected-elements-are-hidden-use-show-all"), 'warn')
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
    scheduleGeometrySync()
  }

  /** 恢复项目文档里的逐构件隐藏（只保留索引里存在的构件）。 */
  function restoreHiddenElements(ids) {
    const next = new Set()
    for (const id of Array.isArray(ids) ? ids : []) {
      if (typeof id === 'string' && id !== '' && elementOf(id) !== null) next.add(id)
    }
    set({ hiddenElements: next })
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

  function getView() {
    return {
      hiddenStoreys: state.hiddenStoreys,
      hiddenElements: state.hiddenElements,
      soloStoreyId: state.soloStoreyId,
      isolatedId: state.isolatedId,
    }
  }

  /* ───────────────────────── 只读查询（M3 AI 工具） ─────────────────────────
   *
   * 下列方法供 `bim.*` 只读 AI 工具查询构件属性与几何包围盒。它们**不修改
   * 选择/视图/属性状态、不发通知**：与 UI 的 selectElement（会触发属性面板
   * 请求）区分开，避免 AI 只是读一个构件就改变用户眼前的选择。
   */

  /**
   * 按 id 或 GUID 解析构件（索引未就绪或查不到返回 null）。
   * 与 `elementOf` 同口径：先按 expressID，再按 GUID。
   */
  function findElement(ref) {
    return elementOf(ref)
  }

  /**
   * 只读读取一个构件的属性集（不写选择、不写 state.propertySets、不 notify）。
   *
   * @param {string} ref 构件 id 或 GUID
   * @returns {Promise<{ok:true, element:object, propertySets:object[]}
   *   | {ok:false, error:{code:string,message:string}}>}
   */
  async function readProperties(ref) {
    const element = elementOf(ref)
    if (element === null) {
      return {
        ok: false,
        error: {
          code: 'element-not-found',
          message: t("bim.element-1-was-not-found-in-link-0", { 0: state.linkId ?? t('bim.unknown'), 1: String(ref) }),
        },
      }
    }
    if (typeof client.properties !== 'function') {
      return {
        ok: false,
        error: {
          code: 'properties-unavailable',
          message: t("bim.this-host-does-not-support-reading-element"),
        },
      }
    }
    try {
      const payload = await client.properties(element.id)
      return {
        ok: true,
        element,
        propertySets: Array.isArray(payload?.propertySets) ? payload.propertySets : [],
      }
    } catch (error) {
      return { ok: false, error: errorOf(error) }
    }
  }

  /**
   * 当前已加载几何里、满足过滤条件的 chunk 合并 AABB（文件世界坐标，米）。
   *
   * 数据源就是 store 自己的 `state.chunks`（v1）与 `state.pages`（v2 合并页），
   * 不另读 IFC、不重建几何；`chunkBounds` 用建页时同一个纯函数。
   * 按楼层惰性加载时这里只覆盖**已加载**的楼层，调用方负责把这一点告知模型。
   */
  function loadedBounds(acceptElementId = null) {
    let minX = Infinity
    let minY = Infinity
    let minZ = Infinity
    let maxX = -Infinity
    let maxY = -Infinity
    let maxZ = -Infinity
    let chunkCount = 0
    const include = (elementId, box) => {
      if (box === null || box === undefined) return
      if (acceptElementId !== null && elementId !== acceptElementId) return
      chunkCount += 1
      if (box.min[0] < minX) minX = box.min[0]
      if (box.min[1] < minY) minY = box.min[1]
      if (box.min[2] < minZ) minZ = box.min[2]
      if (box.max[0] > maxX) maxX = box.max[0]
      if (box.max[1] > maxY) maxY = box.max[1]
      if (box.max[2] > maxZ) maxZ = box.max[2]
    }
    // v1（BIFC1）兼容路径：每个 chunk 自带 positions。
    for (const chunk of state.chunks) {
      if (chunk === null || typeof chunk !== 'object') continue
      const elementId = typeof chunk.elementId === 'string' ? chunk.elementId : ''
      if (acceptElementId !== null && elementId !== acceptElementId) continue
      const positions = chunk.positions
      if (!(positions instanceof Float32Array) || positions.length < 3) continue
      include(
        elementId,
        chunkBounds(positions, 0, Math.floor(positions.length / 3)),
      )
    }
    // v2（BIFC2）合并页：页上是一份 positions，chunk 只给顶点区间。
    for (const page of state.pages) {
      if (page === null || typeof page !== 'object') continue
      const positions = page.positions
      if (!(positions instanceof Float32Array)) continue
      const ranges = Array.isArray(page.chunks) ? page.chunks : []
      for (const range of ranges) {
        if (range === null || typeof range !== 'object') continue
        const elementId = typeof range.elementId === 'string' ? range.elementId : ''
        if (acceptElementId !== null && elementId !== acceptElementId) continue
        include(
          elementId,
          chunkBounds(positions, range.vertexStart, range.vertexCount),
        )
      }
    }
    if (chunkCount === 0 || !(minX <= maxX)) return null
    return {
      min: [minX, minY, minZ],
      max: [maxX, maxY, maxZ],
      chunkCount,
    }
  }

  /**
   * 一个构件的已加载几何 AABB（文件世界坐标，米；不含链接对齐变换）。
   *
   * 几何还没加载（所在楼层隐藏/被 LRU 释放）时返回可读失败，让调用方给出
   * "先显示该楼层"的提示，而不是返回空盒子当 0。
   */
  function elementBounds(ref) {
    const element = elementOf(ref)
    if (element === null) {
      return {
        ok: false,
        error: {
          code: 'element-not-found',
          message: t("bim.element-1-was-not-found-in-link-0", { 0: state.linkId ?? t('bim.unknown'), 1: String(ref) }),
        },
      }
    }
    const box = loadedBounds(element.id)
    if (box === null) {
      return {
        ok: false,
        error: {
          code: 'geometry-not-loaded',
          message:
            t("bim.geometry-for-element-0-is-not-loaded-yet-its", { 0: element.id }) +
            t("bim.released-by-lazy-storey-loading-or-the-model") +
            t("bim.show-that-storey-and-wait-for-geometry-to"),
        },
      }
    }
    return { ok: true, element, ...box }
  }

  /** 一条链接当前已加载几何的合并 AABB（文件世界坐标，米；不含对齐变换）。 */
  function linkBounds() {
    const box = loadedBounds(null)
    if (box === null) {
      return {
        ok: false,
        error: {
          code: 'geometry-not-loaded',
          message:
            t("bim.link-0-has-no-loaded-geometry", { 0: state.linkId ?? t('bim.unknown') }) +
            t("bim.the-model-may-still-be-loading-all-storeys-may"),
        },
      }
    }
    return {
      ok: true,
      ...box,
      geometry: {
        mode: state.geometry.mode,
        loading: state.geometry.loading,
        pending: state.geometry.pending,
        loadedStoreys: [...state.geometry.loadedStoreys],
        pendingStoreys: [...state.geometry.pendingStoreys],
        evictedStoreys: [...state.geometry.evictedStoreys],
      },
    }
  }

  /** 视口调试快照（Playwright 验收读相机姿态；没挂载时为 null）。 */
  function getViewportDebug() {
    return viewport !== null && typeof viewport.debug === 'function' ? viewport.debug() : null
  }

  function dispose() {
    disposed = true
    openSeq += 1
    pumpQueued = false
    storeyRuntime = new Map()
    storeyTokens = new Map()
    listeners.clear()
  }

  return {
    getState,
    subscribe,
    getView,
    attach,
    detach,
    selectElement,
    selectElements,
    clearSelection,
    loadPropertyCatalog,
    applyPropertyColor,
    clearPropertyColor,
    getPropertyColor: () => state.colorByProperty,
    findElement,
    readProperties,
    elementBounds,
    linkBounds,
    getVisibleIds,
    selectAllVisible,
    invertVisibleSelection,
    toggleStoreyHidden,
    setStoreyHidden,
    restoreStoreyFilter,
    setSoloStorey,
    setIsolatedElement,
    isolateSelected,
    hideSelected,
    showAll,
    restoreHiddenElements,
    toggleCollapsed,
    setCollapsed,
    /** 当前三角预算（项目视口把它传给 provider，保证两处口径一致）。 */
    getTriangleBudget: () => triangleBudget,
    dispose,
  }
}
