/**
 * 宿主侧的**"打开工作区 → 交给结构工作台"**时序。
 *
 * ## 要解决的问题
 *
 * 结构工作台的五个面板（模型树 / 属性 / 荷载 / 结果 / 底栏表格）读的是
 * `ctx.structAnalysis` 的文档与结果。浏览器拿不到进程内对象，只有
 * `GET /api/struct/state` 快照；而快照的前提是工作台**已经 open 过一份文档**。
 *
 * 演示里没人调用 `POST /api/struct/open`，于是快照永远 `document: null`、
 * 三个面板永远显示"还没有打开文档"——3D 视口自己走 `/api/state` 画得出来，
 * 所以现象看起来像"只有右半边坏了"。
 *
 * 本模块把工作区的打开补齐成一条确定的链：
 *
 * ```
 * ① GET /api/state?workspace=<id>     → 完整 ProjectDocument（projectDocument 字段）
 * ② POST /api/struct/open             → 工作台打开（坏文档也能进编辑器）
 *    · 磁盘项目（origin=workspace）：{workspace, fromWorkspace:true, mode}，
 *      正文由服务端按 workspace 自己读，不再把十几 MB 文档 POST 回来；
 *    · 夹具/生成文档：{workspace, document, mode}，正文必须与 ① 是同一份
 *      （夹具每次生成都会换 guid，不能另取一份）。
 * ③ GET /api/struct/state（source.reload）            → 面板重新读快照
 * ④ 状态栏 / 横幅反映真实状态（派生指纹、求解耗时、提示数、只能编辑）
 * ```
 *
 * ## 为什么 `mode: 'editable'`
 *
 * 求解路径**恒严格**（`/api/solve` 永远严格打开），坏文档在那里一定失败；
 * 如果打开也严格，用户就永远进不了"修文档"的界面。`editable` 允许打开内容层
 * 坏文档，同时把决策字段 `analysisBlocked` 交给界面——**打开**与**能不能算**
 * 是两件事，不能用一个布尔混着说。
 *
 * ## 打开失败也必须让用户看见
 *
 * `POST /api/struct/open` 返回 400 时响应体带 `error` 与 `issues`（打开决策
 * 口径）。这里把它们拼成一条可读消息交给 `notify`，并写进持久横幅；
 * **不**静默吞掉，也不因为打开失败就中断 ③④——面板仍要显示"文档打不开"的
 * 具体原因，而不是继续停在空白。
 *
 * ## 为什么仍要 ① 的 `/api/state`（以及它的 `projectDocument`）
 *
 * `document` 字段是**显示用摘要**（version / name / guid），摘要不能当文档打开。
 * 正文由 `/api/state` 的 `projectDocument` 提供（见 `src/state.ts` 文件头），
 * 它与 `/api/solve` 用的是同一道版本门（v1 自动升级）。前端**不接受**摘要：
 * 缺 `projectDocument` 时明确报错，而不是拿摘要去 POST 一次注定失败的打开。
 * 磁盘项目虽然由服务端按 workspace 取正文，但 ① 仍要更新视口几何并给出
 * `origin`；只有 `origin=workspace` 时才走服务端取正文，夹具/生成文档照旧上传。
 *
 * ## 与客户端插件如何不打架
 *
 * 工作台 `open()` 是"换文档"：它会把上一次求解的结果一起清掉。宿主在
 * `app.js` 里仍然**先打开文档、再把工作区切换处理器交出去**；但首屏的
 * **几何**不再等这个打开动作——客户端插件与宿主 open 并行装载，插件的
 * `openWorkspace()` 只读 `/api/state`、不求解（用户裁决：打开工作区不自动
 * 求解），所以画布可以在树就绪之前先出来。
 *
 * 为了不让视口的文档快照读到"打开之前"的空快照，打开成功后会调用
 * `onWorkbenchOpened`：视口据此（重新）读一次 `/api/struct/state`，
 * 与树共用同一份文档。
 *
 * 同一份文档已经打开过时**不重开**：`open()` 自己按工作区去重在飞 promise，
 * 视口 store 也会抑制"同一工作区已打开"的重复打开，避免首屏两条路径各拉
 * 一次几何。
 *
 * ## 可测试性
 *
 * 不 import 任何浏览器 API：`fetch` / 数据源（`source`）/ `notify` / `setStatus`
 * 全部注入。Node 测试用假 fetch 就能锁住"调用顺序、失败路径、状态文案"，
 * 不需要起 HTTP 服务或浏览器。
 */

import { registerCatalog, t } from '@building-in-one/bio-i18n'
/**
 * 求解状态栏词条（B-07）。注册在应用自己的 catalog 下，而不是往平台包塞词条：
 * 这三态是 demo 状态栏的展示口径。
 */
export const WORKSPACE_STATUS_MESSAGES = {
  'zh-CN': {
    'status.solvedLatest': '已求解（结果最新，耗时 {ms} ms）',
    'status.partialWith': '部分完成（{details}）',
    'status.partiallySolved': '部分完成',
    'status.partialFailed': '失败 {count} 个工况',
    'status.partialNotRun': '未解 {count} 个工况',
    'status.partialSkippedCombinations': '缺 {count} 个组合',
    'workspace.state-not-object': '{url} 的响应不是 JSON 对象',
    'workspace.missing-project-document':
      '{url} 没有 projectDocument 字段：摘要（formatVersion/name/guid）不能当文档打开，宿主无法把完整 ProjectDocument 交给结构工作台。',
    'workspace.id-empty': '工作区 id 为空',
    'workspace.no-fetch-read': '当前环境没有 fetch，无法读取工作区',
    'workspace.no-fetch-open': '当前环境没有 fetch，无法打开文档',
    'workspace.no-source': '宿主没有提供结构工作台数据源',
    'workspace.status.no-document': '结构工作台：未打开文档（{error}）',
    'workspace.issue-more': '另有 {count} 条',
    'workspace.issue-separator': '；',
    'workspace.open-bad-response':
      '打开响应缺少 ok:true（{url} 的形状与契约不一致）',
    'workspace.opening': '结构工作台：正在打开 {workspaceId}…',
    'workspace.read-failed': '读取工作区 {workspaceId} 的完整文档失败：{message}',
    'workspace.open-failed': '结构工作台打不开文档：{error}{details}',
    'workspace.snapshot-load-failed': '读取结构工作台快照失败：{message}',
    'workspace.banner.open-failed': '结构工作台：文档打不开（{error}）{details}',
    'workspace.banner.read-failed': '结构工作台：{message}',
    'workspace.edit-only-notify':
      '文档已打开，但只能编辑：存在会阻止分析的问题（{count} 条），求解/验算已禁用。',
    'workspace.edit-only-banner':
      '只能编辑：文档存在会阻止分析的问题，求解/验算已禁用。{details}',
    'workspace.id-invalid': '宿主没有给出有效的工作区 id，无法打开结构工作台文档。',
    'workspace.open-flow-failed': '打开工作区 {workspaceId} 失败：{message}',
  },
  'en-US': {
    'status.solvedLatest': 'Solved (up to date, {ms} ms)',
    'status.partialWith': 'Partially solved ({details})',
    'status.partiallySolved': 'Partially solved',
    'status.partialFailed': '{count} failed case(s)',
    'status.partialNotRun': '{count} not run',
    'status.partialSkippedCombinations': '{count} missing combination(s)',
    'workspace.state-not-object': 'The response from {url} is not a JSON object',
    'workspace.missing-project-document':
      'The response from {url} has no projectDocument field: the summary (formatVersion/name/guid) cannot be opened as a document, so the host cannot pass a complete ProjectDocument to the struct workbench.',
    'workspace.id-empty': 'Workspace id is empty',
    'workspace.no-fetch-read': 'This environment has no fetch; the workspace cannot be read',
    'workspace.no-fetch-open': 'This environment has no fetch; the document cannot be opened',
    'workspace.no-source': 'The host provided no struct workbench data source',
    'workspace.status.no-document': 'Struct workbench: no document open ({error})',
    'workspace.issue-more': '{count} more',
    'workspace.issue-separator': '; ',
    'workspace.open-bad-response':
      'The open response lacks ok:true ({url} does not match the contract)',
    'workspace.opening': 'Struct workbench: opening {workspaceId}…',
    'workspace.read-failed':
      'Failed to read the full document of workspace {workspaceId}: {message}',
    'workspace.open-failed': 'Struct workbench cannot open the document: {error}{details}',
    'workspace.snapshot-load-failed':
      'Failed to read the struct workbench snapshot: {message}',
    'workspace.banner.open-failed':
      'Struct workbench: document cannot be opened ({error}){details}',
    'workspace.banner.read-failed': 'Struct workbench: {message}',
    'workspace.edit-only-notify':
      'The document opened but is edit-only: {count} issue(s) block analysis, so solving and checks are disabled.',
    'workspace.edit-only-banner':
      'Edit only: the document has issues that block analysis; solving and checks are disabled.{details}',
    'workspace.id-invalid':
      'The host provided no valid workspace id; the struct workbench document cannot be opened.',
    'workspace.open-flow-failed': 'Failed to open workspace {workspaceId}: {message}',
  },
}

registerCatalog('demo-workspace-open', WORKSPACE_STATUS_MESSAGES)


/**
 * 这个演示里打开工作台用的两个端点与打开模式。
 *
 * `mode` 固定 `'editable'`：宽松打开是**编辑修复坏文档**的唯一入口；
 * 能否求解由响应里的 `analysisBlocked` 决定，不由请求模式决定。
 */
export const WORKBENCH_OPEN = {
  state: '/api/state',
  open: '/api/struct/open',
  mode: 'editable',
}

/** 任意异常 → 可显示的一行文本（`String` 对畸形对象可能抛）。 */
function messageOf(error) {
  return error instanceof Error ? error.message : String(error)
}

/** 响应体里安全地取一个可读错误（不是对象 / 没有 error 时返回 `undefined`）。 */
function errorTextOf(payload) {
  if (payload === null || typeof payload !== 'object' || Array.isArray(payload)) return undefined
  const error = payload.error
  return typeof error === 'string' && error.length > 0 ? error : undefined
}

/* ─────────────────── 上次工作区（localStorage）与首屏恢复 ─────────────────── */

/**
 * 「上次成功打开的工作区 id」的 localStorage 键。
 *
 * 前缀与既有宿主偏好一致（`bio-ui.theme.v1` / `bio-ui.layout.v1`）：
 * `bio.<用途>.v1`。带版本号是为了以后换形状时能**明确丢弃**旧值，而不是把
 * 旧形状当新形状读。
 */
export const LAST_WORKSPACE_STORAGE_KEY = 'bio.lastWorkspace.v1'

/** 浏览器 `localStorage`；隐私模式 / 沙箱 / 无 DOM 时返回 `null`（不抛）。 */
function defaultStorage() {
  try {
    const storage = globalThis.localStorage
    return storage === null || storage === undefined ? null : storage
  } catch {
    // 访问 localStorage 本身可能抛（隐私模式 / 沙箱）。
    return null
  }
}

/** 非空字符串（去掉首尾空白）；其它值一律 `null`。 */
function nonEmptyString(value) {
  if (typeof value !== 'string') return null
  const trimmed = value.trim()
  return trimmed === '' ? null : trimmed
}

/**
 * 读上次成功打开的工作区 id。
 *
 * 存储不可用 / 值为空 / 抛异常一律返回 `null`：这是**偏好**，读不到就当没有，
 * 不能让它阻断启动。
 *
 * @param {object|null} [storage] `localStorage` 形状（缺省全局；测试可注入）
 * @returns {string | null}
 */
export function readLastWorkspace(storage = defaultStorage()) {
  if (storage === null || storage === undefined) return null
  try {
    return nonEmptyString(storage.getItem(LAST_WORKSPACE_STORAGE_KEY))
  } catch {
    return null
  }
}

/**
 * 记住一个**成功打开**的工作区 id（覆盖旧值）。
 *
 * @param {string} workspaceId
 * @param {object|null} [storage]
 * @returns {boolean} 是否真的写进去了
 */
export function rememberLastWorkspace(workspaceId, storage = defaultStorage()) {
  const id = nonEmptyString(workspaceId)
  if (id === null || storage === null || storage === undefined) return false
  try {
    storage.setItem(LAST_WORKSPACE_STORAGE_KEY, id)
    return true
  } catch {
    // 配额满 / 隐私模式：记不住不影响本次使用。
    return false
  }
}

/**
 * 清掉上次工作区记录（工作区已不存在 / 打不开时用）。
 *
 * @param {object|null} [storage]
 */
export function clearLastWorkspace(storage = defaultStorage()) {
  if (storage === null || storage === undefined) return
  try {
    storage.removeItem(LAST_WORKSPACE_STORAGE_KEY)
  } catch {
    // 删不掉也没有可做的补救；下次读取仍会再试一次。
  }
}

/** 从 profile id 或 `/api/profile` 响应体里取专业 id。 */
function profileIdOf(profile) {
  if (typeof profile === 'string') return profile
  if (profile === null || typeof profile !== 'object') return null
  const nested = /** @type {Record<string, unknown>} */ (profile).profile
  if (nested !== null && typeof nested === 'object' && !Array.isArray(nested)) {
    const id = /** @type {Record<string, unknown>} */ (nested).id
    if (typeof id === 'string') return id
  }
  const id = /** @type {Record<string, unknown>} */ (profile).id
  return typeof id === 'string' ? id : null
}

/**
 * 这个 profile 是否装配了结构工作台（决定要不要恢复上次工作区）。
 *
 * 能力字段优先（`structAnalysis: true`）：自定义 profile 只要装了结构工作台
 * 就同样适用；只有拿到 id、拿不到能力时（测试 / 旧宿主）才按 `struct` 认。
 */
function hasStructWorkbench(profile) {
  if (typeof profile === 'string') return profile === 'struct'
  if (profile === null || typeof profile !== 'object') return false
  const capabilities = /** @type {Record<string, unknown>} */ (profile).capabilities
  if (
    capabilities !== null &&
    typeof capabilities === 'object' &&
    !Array.isArray(capabilities) &&
    /** @type {Record<string, unknown>} */ (capabilities).structAnalysis === true
  ) {
    return true
  }
  return profileIdOf(profile) === 'struct'
}

/**
 * 首屏该打开哪个工作区（**纯判定**，不发请求）。
 *
 * 优先级：URL 的 `?workspace=` > 上次成功打开的工作区 > 不自动恢复（调用方
 * 保持现有默认：列表第一项）。URL 优先保证分享链接 / 脚本验收不被本地记录
 * 覆盖；非结构工作台页面不恢复（否则 CAD/BIM 页会尝试打开结构夹具）。
 *
 * @param {{
 *   urlWorkspace?: string | null,
 *   storedId?: string | null,
 *   profile?: unknown,
 * }} [input]
 * @returns {{ source: 'url' | 'stored' | 'none', workspaceId: string | null }}
 */
export function shouldAutoOpen({ urlWorkspace = null, storedId = null, profile = null } = {}) {
  const fromUrl = nonEmptyString(urlWorkspace)
  if (fromUrl !== null) return { source: 'url', workspaceId: fromUrl }
  if (!hasStructWorkbench(profile)) return { source: 'none', workspaceId: null }
  const stored = nonEmptyString(storedId)
  if (stored !== null) return { source: 'stored', workspaceId: stored }
  return { source: 'none', workspaceId: null }
}

/**
 * 从 `/api/state` 响应体取完整文档；形状不对返回 `{ error }`（不抛）。
 *
 * 为什么只认 `projectDocument`：`document` 是显示用摘要（version/name/guid），
 * 摘要不能当文档打开（见文件头）。
 *
 * @param {unknown} payload
 * @param {string} [stateUrl] 报错文案里的端点名
 * @returns {{ document: unknown, origin?: string } | { error: string }}
 */
export function projectDocumentOfState(payload, stateUrl = WORKBENCH_OPEN.state) {
  if (payload === null || typeof payload !== 'object' || Array.isArray(payload)) {
    return { error: t('workspace.state-not-object', { url: stateUrl }) }
  }
  const record = /** @type {Record<string, unknown>} */ (payload)
  const document = record.projectDocument
  if (document === undefined || document === null) {
    return {
      error: t('workspace.missing-project-document', { url: stateUrl }),
    }
  }
  return typeof record.origin === 'string' ? { document, origin: record.origin } : { document }
}

/**
 * 探测一个工作区现在还能不能读（**不发 POST /open**，只验证恢复是否可行）。
 *
 * 恢复上次工作区失败时必须能给出**可读原因**并清掉记录，所以这里把
 * HTTP 非 2xx、非 JSON、缺 `projectDocument`、网络异常都折成 `{ ok:false, reason }`，
 * 永远不抛。
 *
 * @param {{
 *   workspaceId: string,
 *   fetch?: typeof fetch,
 *   stateUrl?: string,
 * }} input
 * @returns {Promise<{ ok: true, payload: unknown } | { ok: false, reason: string }>}
 */
export async function probeWorkspaceDocument({ workspaceId, fetch: fetchImpl, stateUrl } = {}) {
  const id = nonEmptyString(workspaceId)
  if (id === null) return { ok: false, reason: t('workspace.id-empty') }
  const doFetch = typeof fetchImpl === 'function' ? fetchImpl : globalThis.fetch
  if (typeof doFetch !== 'function') {
    return { ok: false, reason: t('workspace.no-fetch-read') }
  }
  const url = typeof stateUrl === 'string' ? stateUrl : WORKBENCH_OPEN.state
  try {
    const response = await doFetch(`${url}?workspace=${encodeURIComponent(id)}`, {
      headers: { accept: 'application/json' },
    })
    let payload = null
    try {
      payload = await response.json()
    } catch {
      payload = null
    }
    if (!response.ok) {
      return { ok: false, reason: errorTextOf(payload) ?? `HTTP ${response.status}` }
    }
    const extracted = projectDocumentOfState(payload, url)
    if ('error' in extracted) return { ok: false, reason: extracted.error }
    return { ok: true, payload }
  } catch (error) {
    return { ok: false, reason: messageOf(error) }
  }
}

/**
 * 首屏工作区决定（含"上次工作区"恢复、失败清记录）。
 *
 * 不负责打开文档，只决定**打开谁**，并把能复用给工作台/视口的那次
 * `/api/state` 请求（`prefetched`）带出来。失败时清掉记录并回退到列表第一项：
 * 客户端结构插件在没有有效 `?workspace=` 时**总会**打开列表第一项，宿主若停在
 * "没有文档"会让画布与工作台面板不一致，而且第一项此时已在 shell 里处于选中态、
 * 无法再通过下拉框触发打开。回退到第一项并给出持久提示，是"不卡死"的落点。
 *
 * @param {{
 *   urlWorkspace?: string | null,
 *   storedId?: string | null,
 *   profile?: unknown,
 *   workspaces?: readonly unknown[],
 *   fetch?: typeof fetch,
 *   stateUrl?: string,
 *   storage?: object | null,
 * }} [input]
 * @returns {Promise<{
 *   source: 'url' | 'stored' | 'first' | 'none',
 *   workspaceId: string | null,
 *   prefetched: Promise<unknown> | null,
 *   fallbackId: string | null,
 *   failure: { workspaceId: string, reason: string } | null,
 * }>}
 */
export async function resolveStartupWorkspace({
  urlWorkspace = null,
  storedId = null,
  profile = null,
  workspaces = [],
  fetch: fetchImpl,
  stateUrl,
  storage = defaultStorage(),
} = {}) {
  const list = Array.isArray(workspaces) ? workspaces : []
  const firstId = nonEmptyString(/** @type {Record<string, unknown>} */ (list[0] ?? {})?.id)
  const decision = shouldAutoOpen({ urlWorkspace, storedId, profile })

  if (decision.source === 'url') {
    // 与旧行为一致：URL 命中列表就用它，旧链接里的失效 id 回退第一项（不报错、
    // 不清记录——URL 是用户本次的显式选择，不是"上次工作区"）。
    const target = list.find(
      (item) =>
        item !== null &&
        typeof item === 'object' &&
        /** @type {Record<string, unknown>} */ (item).id === decision.workspaceId,
    )
    const id = nonEmptyString(
      /** @type {Record<string, unknown>} */ (target ?? list[0] ?? {})?.id,
    )
    return {
      source: 'url',
      workspaceId: id,
      prefetched: null,
      fallbackId: firstId,
      failure: null,
    }
  }

  if (decision.source === 'stored') {
    const probe = await probeWorkspaceDocument({
      workspaceId: decision.workspaceId,
      ...(typeof fetchImpl === 'function' ? { fetch: fetchImpl } : {}),
      ...(typeof stateUrl === 'string' ? { stateUrl } : {}),
    })
    if (probe.ok) {
      return {
        source: 'stored',
        workspaceId: decision.workspaceId,
        prefetched: Promise.resolve(probe.payload),
        fallbackId: firstId,
        failure: null,
      }
    }
    clearLastWorkspace(storage)
    return {
      source: firstId === null ? 'none' : 'first',
      workspaceId: firstId,
      prefetched: null,
      fallbackId: firstId,
      failure: { workspaceId: decision.workspaceId, reason: probe.reason },
    }
  }

  return {
    source: firstId === null ? 'none' : 'first',
    workspaceId: firstId,
    prefetched: null,
    fallbackId: firstId,
    failure: null,
  }
}

/**
 * 把问题清单折成一行可读文本。
 *
 * `issues` 来自 HTTP 响应（运行时不可信）：逐条检查 `code` / `message` 的
 * 类型，形状不对的条目跳过——**丢弃坏条目，而不是让整条提示消失**。
 *
 * @param {unknown} issues
 * @param {number} [limit] 最多列几条；其余折成"另有 N 条"
 * @returns {string} 空串 = 没有可显示的问题
 */
export function summarizeIssues(issues, limit = 3) {
  if (!Array.isArray(issues) || issues.length === 0) return ''
  /** @type {string[]} */
  const lines = []
  for (const candidate of issues) {
    // 形状不对的条目**丢弃这一条**：不能把半截对象拼成"像样的问题"，
    // 也不能让它把"另有 N 条"的计数撑大（N 只数真正能显示出来的）。
    if (candidate === null || typeof candidate !== 'object') continue
    const record = /** @type {Record<string, unknown>} */ (candidate)
    const code = typeof record.code === 'string' ? record.code : ''
    const message = typeof record.message === 'string' ? record.message : ''
    if (code === '' && message === '') continue
    lines.push(message === '' ? code : code === '' ? message : `${code}: ${message}`)
  }
  if (lines.length === 0) return ''
  const shown = lines.slice(0, limit)
  const rest = lines.length - shown.length
  if (rest > 0) shown.push(t('workspace.issue-more', { count: rest }))
  return shown.join(t('workspace.issue-separator'))
}

/**
 * 从数据源读一份"面板看到的状态"。
 *
 * 每一步单独 try：读文档失败不应连带丢掉结果与问题清单（与快照构造同策略）。
 * `analysisBlocked` fail-closed（只有明确的 `false` 才算可分析）。
 *
 * @param {object | undefined} source
 * @returns {{
 *   hasDocument: boolean,
 *   documentError: string | null,
 *   run: any,
 *   issues: readonly unknown[] | undefined,
 *   fingerprint: string | undefined,
 *   analysisBlocked: boolean,
 * }}
 */
export function readWorkbenchState(source) {
  /** @type {ReturnType<typeof readWorkbenchState>} */
  const reading = {
    hasDocument: false,
    documentError: null,
    run: undefined,
    issues: undefined,
    fingerprint: undefined,
    analysisBlocked: true,
  }
  if (source === null || source === undefined) {
    reading.documentError = t('workspace.no-source')
    return reading
  }
  try {
    const document = typeof source.document === 'function' ? source.document() : undefined
    reading.hasDocument = document !== undefined && document !== null
  } catch (error) {
    reading.hasDocument = false
    reading.documentError = messageOf(error)
  }
  try {
    reading.issues = typeof source.documentIssues === 'function' ? source.documentIssues() : undefined
  } catch {
    // 读不到问题清单：保持 undefined（"不知道"），不补空数组冒充"没有问题"。
    reading.issues = undefined
  }
  try {
    reading.run = typeof source.result === 'function' ? source.result() : undefined
  } catch {
    reading.run = undefined
  }
  try {
    const fingerprint = source.derivationFingerprint
    reading.fingerprint = typeof fingerprint === 'string' && fingerprint.length > 0 ? fingerprint : undefined
  } catch {
    reading.fingerprint = undefined
  }
  try {
    // 决策字段 fail-closed：getter 抛错 / 非布尔都按"不能分析"。
    reading.analysisBlocked = source.analysisBlocked !== false
  } catch {
    reading.analysisBlocked = true
  }
  return reading
}

/** `run` 里读 `elapsedMs`（非有限值 / 缺字段 → `undefined`，不显示假耗时）。 */
function elapsedMsOf(run) {
  if (run === null || typeof run !== 'object') return undefined
  const value = run.elapsedMs
  return typeof value === 'number' && Number.isFinite(value) ? value : undefined
}

/**
 * 求解状态文案（B-07）。
 *
 * 只显示"耗时"会把"部分工况失败、组合缺失"的部分结果说成与完整求解同一种
 * 状态。这里显式区分三态：
 *  - 从未求解 → "尚未求解"；
 *  - `complete === false`（或旧宿主给 `runSummary.complete === false`）→
 *    "部分完成"并列出失败 / 未解 / 缺失组合数；
 *  - 其余 → "已求解（结果最新）"。
 *
 * 旧结果没有 `complete` 字段时按已求解处理（不把读不到误报成不完整）。
 *
 * @param {unknown} run
 * @returns {string}
 */
function solveStatusText(run) {
  const elapsed = elapsedMsOf(run)
  if (elapsed === undefined) return t('status.notSolved')
  const record = run !== null && typeof run === 'object' ? /** @type {Record<string, unknown>} */ (run) : {}
  const summary =
    record.runSummary !== null && typeof record.runSummary === 'object'
      ? /** @type {Record<string, unknown>} */ (record.runSummary)
      : undefined
  const explicitComplete =
    record.complete === false || (summary !== undefined && summary.complete === false)
      ? false
      : true
  if (explicitComplete) return t('status.solvedLatest', { ms: elapsed })
  /** @type {string[]} */
  const details = []
  const count = (value) => (typeof value === 'number' && Number.isFinite(value) ? value : 0)
  const failedCases = summary === undefined ? 0 : count(summary.failedCases)
  const notRunCases = summary === undefined ? 0 : count(summary.notRunCases)
  const skippedCombinations = summary === undefined ? 0 : count(summary.skippedCombinations)
  if (failedCases > 0) details.push(t('status.partialFailed', { count: failedCases }))
  if (notRunCases > 0) details.push(t('status.partialNotRun', { count: notRunCases }))
  if (skippedCombinations > 0) {
    details.push(t('status.partialSkippedCombinations', { count: skippedCombinations }))
  }
  return details.length === 0
    ? t('status.partiallySolved')
    : t('status.partialWith', { details: details.join(' · ') })
}

/**
 * 一行状态栏文案。
 *
 * 分段固定为：`派生 <指纹> · 求解 <n> ms（或"尚未求解"） · ⚠ <n> 个提示`，
 * 只能编辑时前面加 `只能编辑`。为什么要把"派生指纹"和"提示数"放进状态栏：
 * 用户需要一眼看到"算的是哪套规则、有没有需要处理的问题"，而不是点开
 * 底栏「校验问题」才发现文档有 3 条提示。
 *
 * @param {ReturnType<typeof readWorkbenchState>} reading
 * @returns {string}
 */
export function describeWorkbenchStatus(reading) {
  if (typeof reading.documentError === 'string' && reading.documentError.length > 0) {
    return t('workspace.status.no-document', { error: reading.documentError })
  }
  const fingerprint =
    reading.fingerprint !== undefined
      ? reading.fingerprint
      : reading.run !== null && typeof reading.run === 'object' && typeof reading.run.derivedFingerprint === 'string'
        ? reading.run.derivedFingerprint
        : undefined
  const parts = [t('status.derived', { fingerprint: fingerprint ?? '—' })]
  parts.push(solveStatusText(reading.run))
  parts.push(
    Array.isArray(reading.issues)
      ? t('status.issueCount', { count: reading.issues.length })
      : t('status.issueUnknown'),
  )
  if (reading.analysisBlocked) parts.unshift(t('status.editOnly'))
  return parts.join(' · ')
}

/**
 * 状态栏该显示哪一行。
 *
 * 结构 profile 下**工作台状态优先**：它包含"派生指纹 / 求解耗时 / 提示数"，
 * 以及最关键的"只能编辑"。反过来说，让插件自己的状态盖掉它是危险的——
 * 插件在求解失败后也会写一条状态（例如"求解失败：…"），而"文档只能编辑"
 * 这个事实必须一直留在用户眼前；刷新页面后也一样（挡住的是求解/验算入口）。
 *
 * 唯一的例外是**进行中**的提示（`正在求解…` / `正在加载模型…`）：那是过程
 * 反馈，工作台状态只在打开/结果事件里更新，盖掉它会让界面看起来卡住。
 *
 * @param {unknown} pluginStatus 插件通过 `api.setStatus` 写的状态
 * @param {unknown} workbenchStatus 工作台状态（本模块 {@link describeWorkbenchStatus} 的产物）
 * @returns {string} 要写进状态栏的文本；空串 = 两边都没有内容
 */
export function selectStatusText(pluginStatus, workbenchStatus) {
  const plugin = typeof pluginStatus === 'string' ? pluginStatus.trim() : ''
  const workbench = typeof workbenchStatus === 'string' ? workbenchStatus.trim() : ''
  // "正在…"是过程反馈：压过工作台状态，否则求解期间界面显示上一次的结论。
  // 插件状态随 locale 生成，英文的进行时开场也要识别，否则英文界面在求解
  // 期间会一直显示上一次的结论。
  if (
    plugin.startsWith('正在') ||
    /^(?:Solving|Loading|Saving|Opening|Reading|Importing|Exporting|Running|Computing|Generating|Preparing|Building|Checking|Applying|Deleting|Renaming|Starting|Switching)\b/u.test(
      plugin,
    )
  ) {
    return plugin
  }
  return workbench !== '' ? workbench : plugin
}

/**
 * 造一个工作区打开器。
 *
 * @param {{
 *   source?: object,                       // 结构工作台数据源（需要 reset/reload/document/...）
 *   fetch?: typeof fetch,                  // 注入用；缺省 globalThis.fetch
 *   notify?: (message: string, kind?: string) => void,
 *   setStatus?: (text: string) => void,
 *   showBanner?: (text: string | null) => void,  // 持久横幅（null = 隐藏）
 *   onWorkbenchOpened?: (detail: { workspaceId: string, opened: boolean }) => void,
 *   prefetchedState?: (workspaceId: string) => Promise<unknown> | null,
 *   stateUrl?: string,
 *   openUrl?: string,
 *   mode?: string,
 * }} options
 */
export function createWorkspaceOpener(options) {
  const fetchImpl = typeof options?.fetch === 'function' ? options.fetch : globalThis.fetch
  const source = options?.source
  const notify = typeof options.notify === 'function' ? options.notify : () => {}
  const setStatus = typeof options.setStatus === 'function' ? options.setStatus : () => {}
  const showBanner = typeof options.showBanner === 'function' ? options.showBanner : () => {}
  const onWorkbenchOpened =
    typeof options.onWorkbenchOpened === 'function' ? options.onWorkbenchOpened : () => {}
  const prefetchedState =
    typeof options.prefetchedState === 'function' ? options.prefetchedState : () => null
  const stateUrl = typeof options.stateUrl === 'string' ? options.stateUrl : WORKBENCH_OPEN.state
  const openUrl = typeof options.openUrl === 'string' ? options.openUrl : WORKBENCH_OPEN.open
  const mode = typeof options.mode === 'string' ? options.mode : WORKBENCH_OPEN.mode

  /** 最近一次**成功**打开的文档（同一份不重开，见文件头）。 */
  let last = null
  /** 正在跑打开流程的工作区：同一工作区并发调用复用同一个 promise。 */
  const inFlight = new Map()
  /**
   * 串行链：打开的**服务端效果**是按请求顺序落地的。
   * 快速连点两个工作区时，若并发发 POST，最后到达的那个才决定服务器状态，
   * 界面却以为打开的是后点的那个——串行化让"最后点的赢"成为确定行为。
   */
  let chain = Promise.resolve()

  function reportStatus() {
    const text = describeWorkbenchStatus(readWorkbenchState(source))
    setStatus(text)
    return text
  }

  /**
   * 读完整文档；返回 `{ document }` 或 `{ error }`（不抛）。
   *
   * 首屏由 `app.js` **预取**同一个 `/api/state`（与视口几何共用一次请求）：
   * `prefetchedState(workspaceId)` 给了 promise 就直接用，不再发第二次；
   * 预取失败 / 形状不可消费时回落到正常请求，错误口径与原来一致。
   */
  async function readProjectDocument(workspaceId) {
    if (typeof fetchImpl !== 'function') return { error: t('workspace.no-fetch-read') }
    let prefetched = null
    try {
      prefetched = prefetchedState(workspaceId)
    } catch {
      // 预取读取函数本身失败：当作没有预取。
      prefetched = null
    }
    if (prefetched !== null && prefetched !== undefined && typeof prefetched.then === 'function') {
      try {
        const fromPrefetch = projectDocumentOfState(await prefetched, stateUrl)
        if (!('error' in fromPrefetch)) return fromPrefetch
      } catch {
        // 预取失败不是打开失败：回落到自己请求。
      }
    }
    try {
      const response = await fetchImpl(`${stateUrl}?workspace=${encodeURIComponent(workspaceId)}`, {
        headers: { accept: 'application/json' },
      })
      let payload = null
      try {
        payload = await response.json()
      } catch {
        payload = null
      }
      if (!response.ok) {
        return { error: errorTextOf(payload) ?? `HTTP ${response.status}` }
      }
      return projectDocumentOfState(payload, stateUrl)
    } catch (error) {
      return { error: messageOf(error) }
    }
  }

  /**
   * POST 打开；返回 `{ opened, issues }` 或 `{ error, issues }`（不抛）。
   */
  async function postOpen(body) {
    if (typeof fetchImpl !== 'function') {
      return { error: t('workspace.no-fetch-open'), issues: [] }
    }
    try {
      const response = await fetchImpl(openUrl, {
        method: 'POST',
        headers: { 'content-type': 'application/json', accept: 'application/json' },
        body: JSON.stringify(body),
      })
      let payload = null
      try {
        payload = await response.json()
      } catch {
        payload = null
      }
      const record =
        payload !== null && typeof payload === 'object' && !Array.isArray(payload)
          ? /** @type {Record<string, unknown>} */ (payload)
          : {}
      const decisionIssues = Array.isArray(record.issues) ? record.issues : []
      if (response.ok) {
        if (record.ok !== true) {
          // 200 但 ok !== true：不把"形状不认识"当成功——打开与否是决策，不能猜。
          return {
            error: t('workspace.open-bad-response', { url: openUrl }),
            issues: decisionIssues,
          }
        }
        return {
          opened: record,
          // 展示口径：优先用工作台注入特化后重算的清单，缺了才退回打开决策口径。
          issues: Array.isArray(record.documentIssues) ? record.documentIssues : decisionIssues,
        }
      }
      return {
        error: errorTextOf(payload) ?? `HTTP ${response.status}`,
        issues: decisionIssues,
      }
    } catch (error) {
      return { error: messageOf(error), issues: [] }
    }
  }

  /**
   * 打开客户端拿到的正文。
   *
   * `workspaceId` 一并提交：服务端据此把这份文档登记为"当前工作区"的文档。
   * 没有它时（旧宿主）旧行为不变——夹具按 guid 认，其它文档沿用上一次归属。
   * 磁盘项目必须靠它，否则 `/api/workspace/save` 不知道写回哪个目录。
   */
  function openDocument(document, workspaceId) {
    return postOpen({
      document,
      mode,
      ...(typeof workspaceId === 'string' && workspaceId !== '' ? { workspace: workspaceId } : {}),
    })
  }

  /**
   * 让服务端按 workspace 直接读取磁盘项目正文（不再 POST 十几 MB 的 `document`）。
   *
   * 只有 `/api/state` 的 `origin === 'workspace'`（磁盘项目）才走这里：夹具每次
   * 读取都会生成新 guid，必须由客户端上传它刚看过的同一份正文。
   */
  function openFromWorkspace(workspaceId) {
    return postOpen({
      mode,
      fromWorkspace: true,
      workspace: workspaceId,
    })
  }

  /**
   * 一次完整的打开流程。**永远 resolve**（失败折进返回值 + 用户提示），
   * 这样调用方（工作区切换的闸门）不必为"打不开"再写一条分支。
   */
  async function perform(workspaceId) {
    // 先清空：切换期间面板不能继续显示上一个工作区的树。
    if (source !== null && typeof source === 'object' && typeof source.reset === 'function') {
      try {
        source.reset()
      } catch (error) {
        console.error('[bio-demo] 清空结构工作台快照失败', error)
      }
    }
    showBanner(null)
    setStatus(t('workspace.opening', { workspaceId }))

    // ① 完整文档
    const read = await readProjectDocument(workspaceId)
    const readError = read.error ?? null
    if (readError !== null) {
      notify(t('workspace.read-failed', { workspaceId, message: readError }), 'error')
    }

    // ② 交给工作台打开（拿不到正文就跳过：不拿摘要去撞一次注定 400 的请求）
    let openResult
    if (read.document === undefined) {
      openResult = { error: null, issues: [] }
    } else if (read.origin === 'workspace') {
      // 磁盘项目：服务端已有同一份正文，不必再收一次上传。服务端取不到/打不开时
      // 仍回退到原路径（上传客户端手里的正文），保证打开失败原因与旧行为一致。
      const fromWorkspace = await openFromWorkspace(workspaceId)
      openResult =
        fromWorkspace.opened !== undefined
          ? fromWorkspace
          : await openDocument(read.document, workspaceId)
    } else {
      openResult = await openDocument(read.document, workspaceId)
    }
    const openError = openResult.error ?? null
    /** @type {readonly unknown[]} */
    const issues = Array.isArray(openResult.issues) ? openResult.issues : []
    if (openError !== null) {
      const details = summarizeIssues(issues)
      notify(
        t('workspace.open-failed', {
          error: openError,
          details:
            details === '' ? '' : t('workspace.issue-separator') + details,
        }),
        'error',
      )
    }

    // ②′ 文档已经交给工作台：通知视口可以读**同一份**文档的只读快照了。
    //
    // 放在 ③ 之前是有意的：视口的 `/api/struct/state` 与这里的 `source.reload()`
    // 因此落在同一个 25ms 在飞去重窗口内，服务端只构建一次快照。回调不 await
    // （它是通知，不是打开流程的一步），失败也不影响树/状态栏。
    try {
      onWorkbenchOpened({ workspaceId, opened: openResult.opened !== undefined })
    } catch (error) {
      console.error('[bio-demo] onWorkbenchOpened 回调失败', error)
    }

    // ③ 重读快照：无论 ② 成败都要做。失败时桥会把快照清空，面板显示"读不到"，
    //    而不是继续画上一份文档的树。
    if (source !== null && typeof source === 'object' && typeof source.reload === 'function') {
      try {
        await source.reload()
      } catch (error) {
        notify(t('workspace.snapshot-load-failed', { message: messageOf(error) }), 'error')
      }
    }

    // ④ 状态栏 / 横幅 / 返回结构
    const reading = readWorkbenchState(source)
    const status = describeWorkbenchStatus(reading)
    setStatus(status)

    const blocked = openResult.opened === undefined ? reading.analysisBlocked : openResult.opened.analysisBlocked === true
    if (openError !== null) {
      const details = summarizeIssues(issues)
      showBanner(
        t('workspace.banner.open-failed', {
          error: openError,
          details: details === '' ? '' : ` · ${details}`,
        }),
      )
    } else if (readError !== null) {
      showBanner(t('workspace.banner.read-failed', { message: readError }))
    } else if (blocked) {
      const details = summarizeIssues(issues)
      notify(
        t('workspace.edit-only-notify', { count: issues.length }),
        'error',
      )
      showBanner(
        t('workspace.edit-only-banner', {
          details: details === '' ? '' : ` · ${details}`,
        }),
      )
    } else {
      showBanner(null)
    }

    /** @type {{ workspaceId: string, documentLoaded: boolean, opened: boolean, analysisBlocked: boolean, issues: readonly unknown[], readError: string | null, openError: string | null, status: string }} */
    const result = {
      workspaceId,
      documentLoaded: read.document !== undefined,
      opened: openResult.opened !== undefined,
      analysisBlocked: blocked,
      issues,
      readError,
      openError,
      status,
    }
    if (result.opened) last = result
    return result
  }

  /**
   * 打开一个工作区（首屏与切换都走这里）。
   *
   * 已成功打开的**同一份**文档直接复用：工作台 `open()` 会清掉上一次结果，
   * 而在"切换 → 打开 → 求解"的链路里，重复打开会让刚算出的数字消失。
   *
   * @param {string} workspaceId
   * @returns {Promise<{ workspaceId: string, documentLoaded: boolean, opened: boolean, analysisBlocked: boolean, issues: readonly unknown[], readError: string | null, openError: string | null, status: string }>}
   */
  function open(workspaceId) {
    if (typeof workspaceId !== 'string' || workspaceId.length === 0) {
      const failure = {
        workspaceId: String(workspaceId),
        documentLoaded: false,
        opened: false,
        analysisBlocked: true,
        issues: [],
        readError: t('workspace.id-empty'),
        openError: null,
        status: reportStatus(),
      }
      notify(t('workspace.id-invalid'), 'error')
      return Promise.resolve(failure)
    }
    const existing = inFlight.get(workspaceId)
    if (existing !== undefined) return existing
    // 只有"工作台此刻没有别的打开动作"时才复用：如果另一个工作区的打开还在
    // 队列里，它落地后会把服务器文档换成那一份，此时必须把本次打开排在其后，
    // 否则界面选的是 A、工作台里却停着 B。
    if (last !== null && last.workspaceId === workspaceId && last.opened && inFlight.size === 0) {
      return Promise.resolve(last)
    }

    const run = chain
      .then(() => perform(workspaceId))
      .catch((error) => {
        // perform 契约上不抛；真抛了也不能让"切换工作区的闸门"永远挂着。
        console.error('[bio-demo] 打开工作区流程异常', error)
        notify(
          t('workspace.open-flow-failed', { workspaceId, message: messageOf(error) }),
          'error',
        )
        return {
          workspaceId,
          documentLoaded: false,
          opened: false,
          analysisBlocked: true,
          issues: [],
          readError: messageOf(error),
          openError: null,
          status: reportStatus(),
        }
      })
    chain = run.then(
      () => {},
      () => {},
    )
    inFlight.set(workspaceId, run)
    run.then(
      () => inFlight.delete(workspaceId),
      () => inFlight.delete(workspaceId),
    )
    return run
  }

  return { open, reportStatus, readStatus: () => readWorkbenchState(source) }
}
