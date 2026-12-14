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

import {
  buildSpatialIndex,
  defaultCollapsedIds,
  normalizePropertyColorRule,
  propertyColorForValues,
  visibleElementIds,
} from './logic.js'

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
    throw new Error('bio-plugin-bim: 链接会话需要一个已绑定链接的 IFC 客户端。')
  }
  const notify = options.notify ?? defaultNotify
  const geometryGate = options.geometryGate ?? null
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
      notify('链接记录缺少 id，无法打开。', 'error')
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
    const next = createInitialState()
    next.revision = state.revision + 1
    state = next
    emit()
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
   * ## 串行闸门
   *
   * 多链接项目里 3 个 148 MB 文件同时三角化会把内存打爆（每个会话峰值约
   * 2.4 GB）。`geometryGate` 让每个链接的**拉取循环**排队执行；排队期间
   * 状态保持 `loading`，视口显示"等待几何"。
   *
   * 分页循环：`offset >= total && pending === false` 才停；`limit=512`。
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
    const release = geometryGate === null ? null : await geometryGate.acquire()
    try {
      if (seq !== openSeq) return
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
    } finally {
      release?.()
    }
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
      const message = '当前宿主不支持按属性着色（缺少属性目录接口）。'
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
          throw Object.assign(new Error('IFC 链接会话已经切换。'), {
            code: 'property-catalog-superseded',
          })
        }
        if (!Array.isArray(payload?.entries)) {
          throw Object.assign(new Error('服务端返回的属性目录格式不正确。'), {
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
   * 缺失/空值用中性色，值不唯一用警示色并计数——规则在 `logic.js` 里，M3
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
        message: '按属性着色需要同时选择属性集与属性名。',
      }
      set({ colorByPropertyError: error })
      return { ok: false, error }
    }
    if (typeof client.propertyValues !== 'function') {
      const error = {
        code: 'property-values-unavailable',
        message: '当前宿主不支持按属性着色（缺少批量属性值接口）。',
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
          `模型有 ${state.propertyCatalog.totalElements} 个构件，超过按属性着色上限 ` +
          `${MAX_PROPERTY_COLOR_ELEMENTS} 个；请先过滤/裁剪模型，或改用按类型着色。`,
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
          throw Object.assign(new Error('属性值分页次数超过 10000，已中止。'), {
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
            error: { code: 'cancelled', message: '按属性着色请求已被新的操作取代。' },
          }
        }
        if (page === null || typeof page !== 'object') {
          throw Object.assign(new Error('服务端返回的属性值响应格式不正确。'), {
            code: 'property-values-invalid',
          })
        }
        const pageTotal = Number.isFinite(page.total) ? Math.max(0, Math.trunc(page.total)) : null
        if (pageTotal === null) {
          throw Object.assign(new Error('服务端返回的属性值响应缺少 total。'), {
            code: 'property-values-invalid',
          })
        }
        if (total === null) {
          total = pageTotal
          firstPage = page
          if (total > MAX_PROPERTY_COLOR_ELEMENTS) {
            throw Object.assign(
              new Error(
                `模型有 ${total} 个构件，超过按属性着色上限 ` +
                  `${MAX_PROPERTY_COLOR_ELEMENTS} 个；请先过滤/裁剪模型，或改用按类型着色。`,
              ),
              { code: 'property-colors-too-many-elements' },
            )
          }
          counts.total = total
        } else if (pageTotal !== total) {
          throw Object.assign(
            new Error(`属性值分页的构件总数在读取期间变化（${total} → ${pageTotal}）。`),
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
          throw Object.assign(new Error('属性值分页没有前进，已中止。'), {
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
          error: { code: 'cancelled', message: '按属性着色请求已被新的操作取代。' },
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
          error: { code: 'cancelled', message: '按属性着色请求已被新的操作取代。' },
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
  }

  function setSoloStorey(id) {
    // 'all' 是功能区下拉的"全部楼层"值；store 内部用 null 表示不过滤。
    const next = typeof id === 'string' && id !== '' && id !== 'all' ? id : null
    set({ soloStoreyId: next })
  }

  /** 恢复项目文档里的隔离构件；索引里没有这个构件就忽略（不显示空场景）。 */
  function setIsolatedElement(id) {
    const next = typeof id === 'string' && id !== '' && elementOf(id) !== null ? id : null
    set({ isolatedId: next })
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

  /** 视口调试快照（Playwright 验收读相机姿态；没挂载时为 null）。 */
  function getViewportDebug() {
    return viewport !== null && typeof viewport.debug === 'function' ? viewport.debug() : null
  }

  function dispose() {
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
    dispose,
  }
}
