/**
 * AI 助手的**合并工具表**：客户端注册表（`api.tools`）+ 服务端 `/api/tools`。
 *
 * ## 为什么需要合并层
 *
 * 工具分两处执行，但模型只该看到**一张** function 表：
 *
 * | 来源 | 谁执行 | 例子 |
 * |---|---|---|
 * | 客户端注册表 | 浏览器（用户眼前的图 / 选择集） | `cad.move`、`cad.get_state` |
 * | 服务端 `/api/tools` | Node（无头编排、文档读取、验算） | `struct.query_result`、`struct.get_document` |
 *
 * 合并层只做三件事：并集、名字冲突检查、按来源分派 `call()`。
 * 影响面（`impact`）与确认逻辑**不在这里**——`agent.js` 已经按声明判定，
 * 这里把服务端/客户端声明原样带上去，不多一份判断。
 *
 * ## 求解不进 AI 表
 *
 * `struct.run` / `struct.run_staged` 即使出现在任一侧清单里也会被过滤掉：
 * 求解只能由用户点击/命令触发（见 `@building-in-one/bio-core` 的 `ai-policy`）。
 * `call()` 仍按真实名兜底拒绝，避免旧对话/脚本绕过工具表直调。
 *
 * ## 降级必须说清楚
 *
 * 服务端清单读不到（切换中 503、网络错误、旧服务端没有该端点）时：
 * 客户端工具照常可用，同时把原因放进 `status().issues`，面板显示出来。
 * **不静默消失**：用户需要知道"结构工具为什么不在列表里"。
 *
 * ## 冲突
 *
 * 同名工具同时出现在两边 = 装配错误（同一个动作有两份实现，确认语义会分叉）。
 * 这里保留客户端实现、丢弃服务端同名项，并把冲突写进 issues——显式报告，
 * 而不是让后加载的一方悄悄覆盖。
 */

import {
  AI_PERMISSION_LEVEL_DEFAULT,
  AI_SOLVE_BLOCKED_REASON,
  argsJsonSchema,
  isAiPermissionLevel,
  isAiSolveTool,
} from '@building-in-one/bio-core'

import { t } from './i18n.js'

/** 异常 → 一行可显示的文本。 */
function messageOf(error) {
  return error instanceof Error ? error.message : String(error)
}

/** 是否是普通对象。 */
function isRecord(value) {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
}

/** 一次 HTTP 错误 → 可操作的消息（优先服务端给的 code/message）。 */
function httpErrorOf(status, payload) {
  const suffix = t('ai.tools.http-suffix', { status })
  const error = isRecord(payload) ? payload['error'] : undefined
  if (typeof error === 'string' && error !== '') return `${error}${suffix}`
  if (isRecord(error) && typeof error['message'] === 'string' && error['message'] !== '') {
    const code = typeof error['code'] === 'string' ? `${error['code']}: ` : ''
    return `${code}${error['message']}${suffix}`
  }
  return t('ai.tools.http-status', { status })
}

/** 服务端工具条目 → 模型侧 function schema。 */
function serverFunction(entry) {
  return {
    name: entry.name,
    description: entry.description,
    parameters: argsJsonSchema(entry.parameters),
  }
}

/**
 * 造一张合并工具表。
 *
 * @param options.registry 客户端工具注册表（`api.tools`）；没有时只读服务端
 * @param options.fetch fetch 实现；不给则视为"没有服务端工具"
 * @param options.signal AbortSignal（面板卸载）
 * @param options.url `/api/tools` 地址（测试可注入）
 * @param options.getProjectId `() => string | null`，当前项目 id（L2 权限与文件/求解工具）
 * @param options.getPermissionLevel `() => 'read'|'edit'|'project'`，缺省 L1
 * @returns 与工具桥同形的对象：`list()` / `functions()` / `call()`，
 *   另加 `status()` / `subscribe()` / `refresh()`
 */
export function createMergedTools(options = {}) {
  const registry = options.registry ?? null
  // `options.fetch === null` 是**显式关闭**（测试 / 无网络环境）；
  // 只有"没给"才回退到全局 fetch。
  const fetchImpl =
    options.fetch === null
      ? null
      : typeof options.fetch === 'function'
        ? options.fetch
        : typeof globalThis.fetch === 'function'
          ? globalThis.fetch.bind(globalThis)
          : null
  const url = typeof options.url === 'string' ? options.url : '/api/tools'
  const callUrl = url.endsWith('/tools') ? `${url}/call` : '/api/tools/call'
  const previewUrl = url.endsWith('/tools') ? `${url}/preview` : '/api/tools/preview'
  const signal = options.signal
  const getProjectId =
    typeof options.getProjectId === 'function' ? options.getProjectId : () => null
  const getPermissionLevel =
    typeof options.getPermissionLevel === 'function'
      ? options.getPermissionLevel
      : () => AI_PERMISSION_LEVEL_DEFAULT
  const currentProjectId = () => {
    try {
      const id = getProjectId()
      return typeof id === 'string' && id.trim() !== '' ? id : null
    } catch {
      return null
    }
  }
  const permissionLevelNow = () => {
    try {
      const level = getPermissionLevel()
      return isAiPermissionLevel(level) ? level : AI_PERMISSION_LEVEL_DEFAULT
    } catch {
      return AI_PERMISSION_LEVEL_DEFAULT
    }
  }
  /** 求解工具只在 L2 进入 AI 工具表；L0/L1 继续隐藏并拒绝直调。 */
  const permissionAllowsSolve = () => permissionLevelNow() === 'project'

  /** 服务端工具条目（已按 `/api/tools` 的响应形状归一）。 */
  let serverEntries = []
  /** 合并/加载过程中的问题（面板显示，不抛错）。 */
  let issues = []
  let serverLoaded = false
  let loading = false
  let reloadRequested = false
  let disposed = false
  const listeners = new Set()

  const notify = () => {
    for (const listener of [...listeners]) {
      try {
        listener()
      } catch {
        // 一个订阅者坏了不该阻断其它刷新
      }
    }
  }

  const setIssues = (next) => {
    issues = next
    notify()
  }

  /** 读客户端注册表；注册表实现有毛病时当作空表，不让整块工具表失效。 */
  const clientList = () => {
    if (registry === null || typeof registry.list !== 'function') return []
    try {
      const listed = registry.list()
      return Array.isArray(listed) ? listed.filter((entry) => isRecord(entry)) : []
    } catch {
      return []
    }
  }

  const clientFunctions = () => {
    if (registry === null || typeof registry.functions !== 'function') return []
    try {
      const listed = registry.functions()
      return Array.isArray(listed) ? listed.filter((entry) => isRecord(entry)) : []
    } catch {
      return []
    }
  }

  /**
   * 并集 + 冲突检查。
   *
   * 每次调用都重算：注册表可能在面板挂载之后才登记工具，而服务端清单是异步到的。
   * 工具数量是几十条，重算成本远低于维护缓存失效的复杂度。
   */
  const merged = () => {
    const out = []
    const seen = new Set()
    for (const descriptor of clientList()) {
      const name = typeof descriptor.name === 'string' ? descriptor.name : ''
      if (name === '' || seen.has(name)) continue
      // 求解工具只在 L2 项目受控下进入 AI 工具表；L1 默认仍隐藏。
      if (isAiSolveTool(name) && !permissionAllowsSolve()) continue
      seen.add(name)
      out.push({
        ...descriptor,
        namespace:
          typeof descriptor.namespace === 'string' ? descriptor.namespace : name.split('.')[0],
        title: typeof descriptor.title === 'string' ? descriptor.title : name,
        source: 'client',
      })
    }
    const conflicts = []
    for (const entry of serverEntries) {
      const name = typeof entry.name === 'string' ? entry.name : ''
      if (name === '') continue
      if (isAiSolveTool(name) && !permissionAllowsSolve()) continue
      if (seen.has(name)) {
        conflicts.push(name)
        continue
      }
      seen.add(name)
      out.push({
        ...entry,
        namespace: typeof entry.owner === 'string' ? entry.owner : name.split('.')[0],
        source: 'server',
      })
    }
    if (conflicts.length > 0 && issues.every((issue) => issue.code !== 'tool-name-conflict')) {
      issues = [
        ...issues,
        {
          code: 'tool-name-conflict',
          message: t('ai.tools.conflict', {
            tools: conflicts.join(t('ai.list.separator')),
          }),
        },
      ]
    }
    return out
  }

  /** 读 `/api/tools`；失败只记录原因，不抛给 UI 渲染路径。 */
  const loadServerTools = async () => {
    if (disposed) return
    if (loading) {
      // 项目/权限切换时旧的列表请求可能还在途；记下来，等它结束后再拉一次，
      // 否则用户刚切到 L2 会一直看不到求解工具。
      reloadRequested = true
      return
    }
    if (fetchImpl === null) {
      serverLoaded = true
      setIssues([
        {
          code: 'server-tools-unavailable',
          message: t('ai.tools.no-fetch-list'),
        },
      ])
      return
    }
    const requestProjectId = currentProjectId()
    const requestLevel = permissionLevelNow()
    const requestUrl =
      requestProjectId === null
        ? url
        : `${url}${url.includes('?') ? '&' : '?'}projectId=${encodeURIComponent(requestProjectId)}`
    loading = true
    notify()
    try {
      const response = await fetchImpl(requestUrl, {
        headers: { accept: 'application/json' },
        ...(signal === undefined ? {} : { signal }),
      })
      const payload = await response.json().catch(() => null)
      if (disposed) return
      // 请求发出后项目或权限变了：丢弃旧响应，按当前上下文重新拉一次。
      if (currentProjectId() !== requestProjectId || permissionLevelNow() !== requestLevel) {
        reloadRequested = true
        return
      }
      if (response?.ok !== true) {
        // 503 profile-switching 是最可能的一种：切换期间整页会重载，这里只需如实说。
        serverEntries = []
        serverLoaded = true
        setIssues([
          {
            code: 'server-tools-failed',
            message: t('ai.tools.list-failed', {
              error: httpErrorOf(response?.status ?? 0, payload),
            }),
          },
        ])
        return
      }
      const listed = isRecord(payload) && Array.isArray(payload['tools']) ? payload['tools'] : null
      if (listed === null) {
        serverLoaded = true
        setIssues([
          {
            code: 'server-tools-invalid',
            message: t('ai.tools.list-invalid'),
          },
        ])
        return
      }
      serverEntries = listed.filter((entry) => isRecord(entry) && typeof entry.name === 'string')
      serverLoaded = true
      setIssues([])
    } catch (error) {
      if (disposed) return
      serverEntries = []
      serverLoaded = true
      setIssues([
        {
          code: 'server-tools-failed',
          message: t('ai.tools.list-failed', { error: messageOf(error) }),
        },
      ])
    } finally {
      loading = false
      if (reloadRequested && !disposed) {
        reloadRequested = false
        void loadServerTools()
      } else {
        notify()
      }
    }
  }

  /** 服务端调用：结果规范成与客户端注册表同形的 `{ ok, ... }`。 */
  const callServer = async (name, args, callOptions = {}) => {
    if (fetchImpl === null) {
      return { ok: false, error: t('ai.tools.no-fetch-call') }
    }
    let response
    const projectId = currentProjectId()
    try {
      response = await fetchImpl(callUrl, {
        method: 'POST',
        headers: { 'content-type': 'application/json', accept: 'application/json' },
        body: JSON.stringify({
          name,
          arguments: args ?? {},
          ...(callOptions.confirmed === true ? { confirmed: true } : {}),
          ...(projectId === null ? {} : { projectId }),
        }),
        ...(signal === undefined ? {} : { signal }),
      })
    } catch (error) {
      return { ok: false, error: t('ai.tools.call-failed', { error: messageOf(error) }) }
    }
    const payload = await response.json().catch(() => null)
    if (response?.ok !== true) {
      const detail = isRecord(payload) ? payload['error'] : undefined
      const code = isRecord(detail) && typeof detail['code'] === 'string' ? detail['code'] : ''
      const message = httpErrorOf(response?.status ?? 0, payload)
      // 写盘 / 不可逆工具在网关上是**先拒绝、等用户确认**：403
      // `tool-confirmation-required` 不是失败，而是 agent.js 二次确认流程的
      // 触发信号。映射成 `requiresConfirmation` 后，面板才会弹「确认执行」，用户
      // 点头后再带顶层 `confirmed:true` 重试。若像普通 4xx 一样直接回给模型，
      // 不可逆操作会永远执行不了（模型没有资格替用户点头）。
      if (code === 'tool-confirmation-required') {
        return {
          ok: false,
          // 面板会把这句直接显示在「确认执行」旁；用用户能读懂的文案，
          // 不把网关的 `confirmed:true` 字段名甩到用户脸上（模型侧仍能从
          // requiresConfirmation 判断该做什么）。
          error: t('ai.confirm.irreversible'),
          requiresConfirmation: true,
          impact: 'irreversible',
        }
      }
      return { ok: false, error: message }
    }
    if (isRecord(payload) && payload['ok'] === true) {
      const value = payload['result']
      const content = Array.isArray(payload['content']) ? payload['content'] : null
      return {
        ok: true,
        value,
        content:
          content !== null && content.length > 0
            ? content
            : [{ type: 'text', text: JSON.stringify(value) ?? String(value) }],
      }
    }
    const error = isRecord(payload) && isRecord(payload['error']) ? payload['error'] : {}
    return {
      ok: false,
      error: typeof error['message'] === 'string' ? error['message'] : t('ai.tools.call-failed-short'),
      ...(Array.isArray(error['issues']) ? { issues: error['issues'] } : {}),
      ...(error['requiresConfirmation'] === true ? { requiresConfirmation: true } : {}),
    }
  }

  const mergedTools = {
    list() {
      return merged().map((entry) => ({
        name: entry.name,
        title: entry.title,
        description: entry.description,
        parameters: entry.parameters,
        impact: entry.impact,
        namespace: entry.namespace,
        owner: entry.namespace,
        source: entry.source,
      }))
    },

    functions() {
      const bySource = new Map()
      for (const fn of clientFunctions()) {
        if (
          typeof fn.name !== 'string' ||
          (isAiSolveTool(fn.name) && !permissionAllowsSolve())
        ) {
          continue
        }
        bySource.set(fn.name, fn)
      }
      for (const entry of serverEntries) {
        if (typeof entry.name !== 'string') continue
        if (isAiSolveTool(entry.name) && !permissionAllowsSolve()) continue
        // 冲突时客户端优先（与 list() 同一取舍）
        if (bySource.has(entry.name)) continue
        bySource.set(entry.name, serverFunction(entry))
      }
      return [...bySource.values()]
    },

    /**
     * 提案预览：**只读**，不执行工具。
     *
     * 服务端工具走 `POST /api/tools/preview`；客户端注册表有 `preview` 时直接调。
     * 任何失败都返回 `undefined`——提案卡退化为"按参数罗列"，不能因为预览坏了
     * 就挡住一次合法的变更确认。
     */
    async preview(name, args) {
      const entry = merged().find((candidate) => candidate.name === name)
      if (entry === undefined) return undefined
      if (entry.source === 'client') {
        if (registry === null || typeof registry.preview !== 'function') return undefined
        try {
          return await registry.preview(name, args)
        } catch {
          return undefined
        }
      }
      if (fetchImpl === null) return undefined
      try {
        const response = await fetchImpl(previewUrl, {
          method: 'POST',
          headers: { 'content-type': 'application/json', accept: 'application/json' },
          body: JSON.stringify({ name, arguments: args ?? {} }),
          ...(signal === undefined ? {} : { signal }),
        })
        const payload = await response.json().catch(() => null)
        if (response?.ok !== true || !isRecord(payload)) return undefined
        return isRecord(payload['preview']) ? payload['preview'] : undefined
      } catch {
        return undefined
      }
    },

    async call(name, args, callOptions = {}) {
      // L0/L1 表里已过滤掉求解工具；这里再兜一次，保证直接按键名调用也读到
      // 可读原因，而不是“工具不存在”。L2 的求解由 agent 先确认再调服务端。
      if (isAiSolveTool(name) && !permissionAllowsSolve()) {
        return {
          ok: false,
          error: t('ai.tools.solve-blocked', { reason: AI_SOLVE_BLOCKED_REASON }),
          rejected: true,
        }
      }
      const entry = merged().find((candidate) => candidate.name === name)
      if (entry === undefined) {
        const available = mergedTools
          .list()
          .map((candidate) => candidate.name)
          .join(t('ai.list.separator'))
        return {
          ok: false,
          error:
            available === ''
              ? t('ai.tools.unknown-empty', { name })
              : t('ai.tools.unknown', { name, available }),
        }
      }
      if (entry.source === 'server') return callServer(name, args, callOptions)
      if (registry === null || typeof registry.call !== 'function') {
        return { ok: false, error: t('ai.tools.client-registry-unavailable', { name }) }
      }
      return registry.call(name, args, callOptions)
    },

    /** 面板显示用：数量、来源、降级原因。 */
    status() {
      const list = merged()
      const client = list.filter((entry) => entry.source === 'client').length
      const server = list.filter((entry) => entry.source === 'server').length
      return {
        client,
        server,
        total: list.length,
        serverLoaded,
        loading,
        issues: [...issues],
      }
    },

    /** 工具表变化（服务端清单到达 / 客户端注册注销）时刷新界面。 */
    subscribe(handler) {
      if (typeof handler !== 'function') return () => {}
      listeners.add(handler)
      const offRegistry =
        registry !== null && typeof registry.subscribe === 'function'
          ? registry.subscribe(handler)
          : () => {}
      return () => {
        listeners.delete(handler)
        try {
          offRegistry()
        } catch {
          // 注销订阅失败不影响面板卸载
        }
      }
    },

    /** 重新读服务端清单（设置/装配变化后由调用方触发；当前只在挂载时用）。 */
    refresh() {
      serverLoaded = false
      return loadServerTools()
    },

    dispose() {
      disposed = true
      listeners.clear()
    },
  }

  void loadServerTools()
  return mergedTools
}

/**
 * 旧全局桥（`window.__draftTools`）的只读适配器。
 *
 * 只在应用没有提供 `api.tools` 时使用（旧宿主 / 测试）：形状与注册表一致，
 * 因此合并层不必区分"新注册表"与"旧全局"。桥每次调用时重读，
 * 晚挂载的 CAD 插件仍然能被看到。
 */
export function createLegacyToolsView() {
  const read = () => {
    const global = globalThis
    return global.__draftTools ?? global.window?.__draftTools ?? null
  }
  const delegate = (method) => {
    const tools = read()
    if (tools === null || typeof tools[method] !== 'function') return undefined
    return tools[method].bind(tools)
  }
  return {
    list() {
      const fn = delegate('list')
      if (fn === undefined) return []
      try {
        const listed = fn()
        return Array.isArray(listed) ? listed : []
      } catch {
        return []
      }
    },
    functions() {
      const fn = delegate('functions')
      if (fn === undefined) return []
      try {
        const listed = fn()
        return Array.isArray(listed) ? listed : []
      } catch {
        return []
      }
    },
    async call(name, args, callOptions = {}) {
      const fn = delegate('call')
      if (fn === undefined) {
        return { ok: false, error: t('ai.tools.legacy-unavailable', { name }) }
      }
      return fn(name, args, callOptions)
    },
  }
}

/**
 * 把一张工具表绑定到"取得它时的那个工作区"。
 *
 * 切换工作区时宿主先换文档、再通知面板停旧 turn；这两步之间旧 turn 仍可能
 * 再执行一次工具。守卫在每次 `call()` 时比较当前工作区与取得工具表时的
 * 工作区，不一致就拒绝，避免旧项目的写落到新项目文档。只读的
 * `list()` / `functions()` / `status()` 等继续透传，工具目录不会因守卫失效。
 *
 * @param tools 原工具表（任何形状；非对象原样返回）
 * @param options.getProjectId `() => string | null`，当前工作区 id
 * @param options.isBlocked `() => boolean`，项目切换期间返回 true
 */
export function guardToolsByProject(tools, options = {}) {
  if (tools === null || tools === undefined || typeof tools !== 'object') return tools
  if (typeof tools.call !== 'function') return tools
  const getProjectId =
    typeof options.getProjectId === 'function' ? options.getProjectId : () => null
  const isBlocked = typeof options.isBlocked === 'function' ? options.isBlocked : () => false
  const normalize = (value) =>
    typeof value === 'string' && value.trim() !== '' ? value : null
  let captured = null
  let capturedOk = false
  try {
    captured = normalize(getProjectId())
    capturedOk = true
  } catch {
    captured = null
    capturedOk = false
  }
  const currentProject = () => {
    try {
      return { ok: true, value: normalize(getProjectId()) }
    } catch {
      return { ok: false, value: null }
    }
  }
  const blockedNow = () => {
    try {
      return isBlocked() === true
    } catch {
      // 守卫自身读不到状态时宁可拒绝工具调用，也不把写落到不确定的文档上。
      return true
    }
  }

  const rejected = () => ({
    ok: false,
    rejected: true,
    error: t('ai.tools.workspace-switched'),
  })

  return new Proxy(tools, {
    get(target, property) {
      if (property === 'call') {
        return async (name, args, callOptions = {}) => {
          const current = currentProject()
          if (blockedNow() || !capturedOk || !current.ok || current.value !== captured) {
            return rejected()
          }
          return target.call(name, args, callOptions)
        }
      }
      return Reflect.get(target, property, target)
    },
  })
}
