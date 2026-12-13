/**
 * 结构专业的 `CommandProvider`（ADR-0070 M2）。
 *
 * 与 `bio-plugin-cad` / `bio-plugin-cad3d` 的 provider **同一契约**，但不复用
 * 它们的执行器：
 *
 *  - `commands()`：6 条轴网命令（`AX` / `AXP` / `AXA` / `AXD` / `AXLS` / `AXIMP`）的
 *    唯一声明；步骤/选项放在 `meta`（`bio-command` 只透传，不解释）；
 *  - `parse()`：坐标/关键字解析委托给纯函数 `axis-draw.js`，输出
 *    `extensions.struct`；**不执行、不写文档**；
 *  - `execute()`：长命令交给视口的轴线绘制控制器
 *    （`viewportCommands.beginAxisCommand`），返回 `pending` 让调用方知道
 *    "命令还在进行"；输入框里的坐标/选项 → 同一个状态机的 `addPoint` /
 *    `finish` / `undo` / `close`；
 *  - `cancel()`：Esc 语义——先取消绘制会话，再清 `AXD` 的待确认状态；
 *  - `help()`：内容来自命令服务的注册表（`context.entries` / `format`），
 *    provider 只决定领域顺序，不维护第二张命令表；
 *  - 补全/↑↓ 历史/空输入重复由共享命令服务与 `bio-command` 提供，本文件只
 *    记住"上一条命令"用于空 Enter 重复。
 *
 * ## 写入：一次命令 = 一次 POST
 *
 * 直线/多段线/圆弧在点序完成后由 `commitAxis` 发**一次**
 * `POST /api/struct/axes`（服务端一条请求 = 一条 undo）。失败时视口保留已输入
 * 点并显示服务端原文，重试不会写半条。`AXD` 的 `DELETE /api/struct/axes/:id`
 * 是服务端唯一提供的删除入口，多条选中就是多条 DELETE（每条一条 undo）——
 * 这是 M0 端点的既有契约，不在 M2 里另造批量接口。
 *
 * ## 为什么不 import 视口 / store
 *
 * `viewportOf` / `commitAxis` / `listAxes` / `deleteAxis` / `selectionOf` /
 * `refresh` 全部由 `client/index.js` 注入。这样 provider 可以在 Node 里用
 * 假视口与假 fetch 单测，不需要 three / DOM，也不会形成
 * viewport → command-provider → viewport 的环。
 */

import {
  AXIS_COMMAND_ALIASES,
  AXIS_COMMAND_IDS,
  addAxisPoint,
  axisDrawModeOf,
  cancelAxisDraw,
  closeAxisPolyline,
  finishAxisDraw,
  parseAxisAlignment,
  parseAxisKeyword,
  resolveAxisCommandId,
  undoAxisPoint,
} from './axis-draw.js'

/** provider 的稳定 id（命令服务的 provider 键）。 */
export const STRUCT_COMMAND_PROVIDER_ID = 'struct'

/** 命令文本历史的 context（与 2D 的 `cad2d`、3D 的 `cad3d` 隔离）。 */
export const STRUCT_COMMAND_HISTORY_CONTEXT = 'struct'

/**
 * 「导入轴网」命令 id：`AXIMP`（别名 `aximport`）。
 *
 * 它**不是**轴线绘制命令：执行只打开对话框，不进入绘制态（`axis-draw.js`
 * 的状态机不认识它，也不该认识——导入是"上传+写文档"，没有逐点输入）。
 */
export const AXES_IMPORT_COMMAND_ID = 'AXIMP'

/** `AXIMP` 的别名（大小写不敏感；命令解析里统一转小写）。 */
export const AXES_IMPORT_ALIASES = Object.freeze(['aximport'])

/** 解析 `AXIMP` / `aximport`；其它输入返回 `null`（交给轴线命令表）。 */
function resolveAxesImportCommandId(raw) {
  if (typeof raw !== 'string') return null
  const value = raw.trim().toLowerCase()
  return value === 'aximp' || value === 'aximport' ? AXES_IMPORT_COMMAND_ID : null
}

/** 命令标签的稳定 id/key（注册权在 `bio-plugin-command`）。 */
export const STRUCT_COMMAND_DOCK_TAB_ID = 'bio-plugin-command.command'
export const STRUCT_COMMAND_DOCK_TAB_KEY = 'command'

/** 命令 meta 里的步骤/选项也参与帮助与提示（注册表只透传）。 */
const COMMANDS = Object.freeze([
  {
    id: AXIS_COMMAND_IDS.line,
    title: '直线轴线',
    aliases: AXIS_COMMAND_ALIASES.AX,
    group: 'struct.axis',
    order: 10,
    description: '两点直线轴线',
    keywords: ['axis', 'line', '轴线', '直线'],
    meta: {
      kind: 'axis',
      curve: 'line',
      steps: ['指定起点', '指定终点'],
      options: ['放弃'],
    },
  },
  {
    id: AXIS_COMMAND_IDS.polyline,
    title: '多段轴线',
    aliases: AXIS_COMMAND_ALIASES.AXP,
    group: 'struct.axis',
    order: 20,
    description: '连续点轴线，可闭合',
    keywords: ['polyline', '轴线', '多段线'],
    meta: {
      kind: 'axis',
      curve: 'polyline',
      steps: ['指定起点', '连续指定下一点', 'Enter 完成 / 输入 闭合'],
      options: ['闭合', '放弃上一点'],
    },
  },
  {
    id: AXIS_COMMAND_IDS.arc,
    title: '圆弧轴线',
    aliases: AXIS_COMMAND_ALIASES.AXA,
    group: 'struct.axis',
    order: 30,
    description: '圆心/半径/起止角四步圆弧（三点弧为后续）',
    keywords: ['arc', '轴线', '圆弧'],
    meta: {
      kind: 'axis',
      curve: 'arc',
      steps: ['指定圆心', '指定半径', '指定起始角', '指定终止角'],
      options: ['放弃'],
      todo: '三点弧（起点/终点/弧上一点）未实现',
    },
  },
  {
    id: AXIS_COMMAND_IDS.delete,
    title: '删除轴线',
    aliases: AXIS_COMMAND_ALIASES.AXD,
    group: 'struct.axis',
    order: 40,
    description: '删除当前选中的轴线（或全部）',
    keywords: ['delete', '轴线', '删除'],
    meta: {
      kind: 'axis',
      curve: null,
      steps: ['选择轴线', '确认删除'],
      options: ['全部'],
    },
  },
  {
    id: AXIS_COMMAND_IDS.list,
    title: '列出轴线',
    aliases: AXIS_COMMAND_ALIASES.AXLS,
    group: 'struct.axis',
    order: 50,
    description: '列出轴线 id/名称/曲线种类/可见',
    keywords: ['list', '轴线', '列表'],
    meta: {
      kind: 'axis',
      curve: null,
      steps: ['列出轴线'],
      options: [],
    },
  },
  {
    id: AXES_IMPORT_COMMAND_ID,
    title: '导入轴网',
    aliases: AXES_IMPORT_ALIASES,
    group: 'struct.axis',
    order: 60,
    description: '从 DXF / DWG 图纸导入轴线（图层/类型过滤 + 预览）',
    keywords: ['import', 'dxf', 'dwg', '轴线', '导入', '轴网'],
    meta: {
      // 不是绘制命令：`kind` 与轴线的 `curve` 区分开，帮助里能看出"打开窗口"。
      kind: 'axes-import',
      curve: null,
      steps: ['选择 DXF / DWG 文件', '勾选图层与类型', '确认导入（一条 undo）'],
      options: [],
    },
  },
])

/**
 * 建立结构命令 provider。
 *
 * @param {{
 *   viewportOf?: () => object | null,
 *   help?: (query: string) => string | null,
 *   keymapText?: string,
 *   notify?: (message: string, tone?: string) => void,
 *   commitAxis?: (curve: object) => Promise<{ok:boolean, id?:number, message?:string}>,
 *   listAxes?: () => Promise<{ok:boolean, axes?:object[], nextAxisId?:number, message?:string}>,
 *   deleteAxis?: (id:number) => Promise<{ok:boolean, message?:string}>,
 *   refresh?: () => Promise<unknown> | unknown,
 *   selectionOf?: () => number[],
 *   fetchImpl?: typeof fetch,
 * }} [options]
 */
export function createStructCommandProvider(options = {}) {
  const source = options !== null && typeof options === 'object' ? options : {}
  const viewportOf = typeof source.viewportOf === 'function' ? source.viewportOf : () => null
  const helpOf = typeof source.help === 'function' ? source.help : null
  const keymapText = typeof source.keymapText === 'string' ? source.keymapText : ''
  const notify = typeof source.notify === 'function' ? source.notify : () => {}
  const refresh = typeof source.refresh === 'function' ? source.refresh : null
  const selectionOf = typeof source.selectionOf === 'function' ? source.selectionOf : () => []
  const fetchImpl =
    typeof source.fetchImpl === 'function'
      ? source.fetchImpl
      : typeof globalThis.fetch === 'function'
        ? globalThis.fetch.bind(globalThis)
        : null

  /**
   * 打开「导入轴网」对话框（由 `client/index.js` 注入）。
   *
   * provider 不 import 对话框文件：这样 Node 单测可以只测命令语义，不需要
   * DOM；对话框本身也只依赖 `api.openDialog*` 与注入的 fetch/store。
   * 返回对话框句柄（或 null = 宿主没有对话框能力）。
   */
  const openImportDialog =
    typeof source.openImportDialog === 'function' ? source.openImportDialog : null

  const commitAxis =
    typeof source.commitAxis === 'function'
      ? source.commitAxis
      : (curve) => postAxis(curve, fetchImpl)
  const listAxes =
    typeof source.listAxes === 'function' ? source.listAxes : () => getAxes(fetchImpl)
  const deleteAxis =
    typeof source.deleteAxis === 'function' ? source.deleteAxis : (id) => removeAxis(id, fetchImpl)

  /** 视口的只读命令入口（未挂载时为 null）。 */
  const viewport = () => {
    try {
      const target = viewportOf()
      return target !== null && typeof target === 'object' ? target : null
    } catch {
      return null
    }
  }
  const promptOf = () => {
    const target = viewport()
    return target !== null && target.prompt !== null && typeof target.prompt === 'object'
      ? target.prompt
      : null
  }
  const axisState = () => {
    const target = viewport()
    if (target === null || typeof target.axisDrawState !== 'function') return null
    try {
      return target.axisDrawState() ?? null
    } catch {
      return null
    }
  }

  /** dock 输出口（挂载时由薄插件注入；未挂载时只写提示条）。 */
  let sink = null
  /** 当前绘制会话：`{commandId, resolve, settled}`；同一时刻至多一个。 */
  let activeDraw = null
  /** 当前等待确认的 AXD：`{ids:number[]}`。 */
  let pendingAxd = null
  let lastCommandId = null
  let promptTimer = 0
  let lastPromptText = ''
  let disposed = false

  const append = (kind, text) => {
    const value = typeof text === 'string' ? text : ''
    if (value.trim() === '') return
    if (sink !== null && typeof sink.append === 'function') {
      try {
        sink.append(kind, value)
      } catch {
        // 薄插件尚未挂载/已卸载：提示条仍是可见出口。
      }
    }
  }

  const clearPromptTimer = () => {
    if (promptTimer !== 0) {
      globalThis.clearTimeout?.(promptTimer)
      promptTimer = 0
    }
  }

  const idlePrompt = () => {
    clearPromptTimer()
    lastPromptText = ''
    try {
      promptOf()?.idle?.()
    } catch {
      // 视口已销毁：没有可收起的提示条。
    }
  }

  /**
   * 命令结果一律**双写**：dock 历史（help/列表/AXLS 这类多行输出）与画布顶部
   * 提示条（"已创建轴线 #3"这类一句回执）。提示条 3.6 s 后收起，与功能区
   * 命令回声同一节奏（`VIEW_COMMAND_FEEDBACK_MS`）。
   */
  const announce = (message, kind = 'result') => {
    const text = typeof message === 'string' ? message : String(message ?? '')
    if (text.trim() === '') return
    append(kind, text)
    lastPromptText = text
    clearPromptTimer()
    const prompt = promptOf()
    if (prompt !== null) {
      try {
        if (kind === 'error') prompt.error?.(text, { cancel: idlePrompt })
        else prompt.command?.(text, { hint: '', cancel: idlePrompt })
      } catch {
        // 提示条可能比命令晚挂/已销毁。
      }
    } else {
      notify(text, kind === 'error' ? 'error' : 'info')
    }
    const timer = globalThis.setTimeout?.(idlePrompt, 3600) ?? 0
    // Node 单测里不让一个 3.6 s 的 UI 计时器拖住进程；浏览器没有 unref。
    timer?.unref?.()
    promptTimer = timer
  }

  const fail = (message) => {
    const text = typeof message === 'string' && message.trim() !== '' ? message.trim() : '命令失败'
    announce(text, 'error')
    return { ok: false, message: text }
  }

  /* ─────────────────────── HTTP（可注入；默认走同源 API） ─────────────────────── */

  async function requestJson(url, init = {}, impl = fetchImpl) {
    if (impl === null) {
      return { ok: false, status: 0, json: null, text: '当前环境没有 fetch' }
    }
    try {
      const response = await impl(url, {
        headers: { 'content-type': 'application/json', accept: 'application/json' },
        ...init,
      })
      let text = ''
      try {
        text = await response.text()
      } catch {
        text = ''
      }
      let json = null
      try {
        json = text === '' ? null : JSON.parse(text)
      } catch {
        json = null
      }
      return { ok: response.ok === true, status: response.status, json, text }
    } catch (error) {
      return {
        ok: false,
        status: 0,
        json: null,
        text: error instanceof Error ? error.message : String(error),
      }
    }
  }

  /** 服务端错误原文：`issues[].message` 优先，否则 HTTP 状态/文本。 */
  function errorTextOf(result, fallback) {
    const issues = Array.isArray(result?.json?.issues) ? result.json.issues : []
    const messages = issues
      .map((issue) => (issue !== null && typeof issue === 'object' ? issue.message : ''))
      .filter((message) => typeof message === 'string' && message.trim() !== '')
    if (messages.length > 0) return messages.join('；')
    if (result?.status === 0 && typeof result?.text === 'string' && result.text !== '') {
      return result.text
    }
    if (typeof result?.json?.message === 'string' && result.json.message !== '') {
      return result.json.message
    }
    return `${fallback}（HTTP ${result?.status ?? 0}）`
  }

  async function postAxis(curve, fetchImplOverride = null) {
    const impl = fetchImplOverride ?? fetchImpl
    if (impl === null) return { ok: false, message: '当前环境没有 fetch' }
    const result = await requestJson(
      '/api/struct/axes',
      { method: 'POST', body: JSON.stringify({ axes: [{ curve }] }) },
      impl,
    )
    if (!result.ok || result.json?.ok !== true) {
      return { ok: false, message: errorTextOf(result, '创建轴线失败') }
    }
    const id = Array.isArray(result.json.createdIds) ? result.json.createdIds[0] : undefined
    return { ok: true, id: Number.isInteger(id) ? id : undefined, curve }
  }

  async function getAxes(fetchImplOverride = null) {
    const impl = fetchImplOverride ?? fetchImpl
    if (impl === null) return { ok: false, message: '当前环境没有 fetch' }
    const result = await requestJson('/api/struct/axes', { method: 'GET' }, impl)
    if (!result.ok || result.json?.ok !== true) {
      return { ok: false, message: errorTextOf(result, '读取轴线列表失败') }
    }
    return {
      ok: true,
      axes: Array.isArray(result.json.axes) ? result.json.axes : [],
      nextAxisId: Number.isInteger(result.json.nextAxisId) ? result.json.nextAxisId : undefined,
    }
  }

  async function removeAxis(id, fetchImplOverride = null) {
    const impl = fetchImplOverride ?? fetchImpl
    if (!Number.isInteger(id) || id <= 0) return { ok: false, message: '轴线 id 不合法' }
    if (impl === null) return { ok: false, message: '当前环境没有 fetch' }
    const result = await requestJson(`/api/struct/axes/${id}`, { method: 'DELETE' }, impl)
    if (!result.ok || result.json?.ok !== true) {
      return { ok: false, message: errorTextOf(result, `删除轴线 #${id} 失败`) }
    }
    return { ok: true, removedId: id }
  }

  async function refreshAfterWrite() {
    if (refresh === null) return
    try {
      await refresh()
    } catch (error) {
      notify(`轴线已写入，但刷新文档快照失败：${error instanceof Error ? error.message : String(error)}`, 'warn')
    }
  }

  /* ─────────────────────── 绘制会话 ─────────────────────── */

  function settleDraw(outcome) {
    const session = activeDraw
    if (session === null) return
    activeDraw = null
    if (!session.settled) {
      session.settled = true
      session.resolve(outcome)
    }
  }

  const callbacks = () => ({
    onCommit: async (curve) => {
      const result = await commitAxis(curve)
      if (result !== null && result.ok === true) {
        await refreshAfterWrite()
        const id = Number.isInteger(result.id) ? ` #${result.id}` : ''
        announce(`已创建轴线${id}`)
      } else {
        announce(
          result !== null && typeof result.message === 'string' && result.message !== ''
            ? result.message
            : '创建轴线失败',
          'error',
        )
      }
      return result
    },
    onCancel: () => {
      settleDraw({ ok: true, cancelled: true })
      announce('已取消轴线命令')
    },
    onClose: (reason) => {
      settleDraw({ ok: reason === 'committed', cancelled: reason !== 'committed' })
    },
  })

  /** 起点/方向/标高：文本坐标解析的上下文。 */
  function inputContext() {
    const state = axisState()
    const points = Array.isArray(state?.points) ? state.points : []
    const from = points[points.length - 1]
    const cursor = Array.isArray(state?.cursor) ? state.cursor : undefined
    let direction
    if (from !== undefined && cursor !== undefined) {
      direction = [cursor[0] - from[0], cursor[1] - from[1], cursor[2] - from[2]]
    } else if (points.length >= 2) {
      const previous = points[points.length - 2]
      direction = [from[0] - previous[0], from[1] - previous[1], from[2] - previous[2]]
    }
    return {
      from,
      direction,
      z: from !== undefined ? from[2] : 0,
    }
  }

  function startAxisCommand(commandId) {
    const target = viewport()
    if (target === null || typeof target.beginAxisCommand !== 'function') {
      return fail('结构视口尚未就绪：请先打开一个工作区')
    }
    const session = { commandId, settled: false, resolve: () => {} }
    const done = new Promise((resolve) => {
      session.resolve = resolve
    })
    activeDraw = session
    let started = null
    try {
      started = target.beginAxisCommand(commandId, callbacks())
    } catch (error) {
      activeDraw = null
      return fail(`无法开始轴线命令：${error instanceof Error ? error.message : String(error)}`)
    }
    if (started === null || typeof started !== 'object' || started.started !== true) {
      activeDraw = null
      return fail(
        started !== null && typeof started.message === 'string'
          ? started.message
          : '无法开始轴线命令',
      )
    }
    lastCommandId = commandId
    append('info', `命令 ${commandId}：${String(started.message ?? '')}`)
    return {
      ok: true,
      executed: true,
      output: String(started.message ?? ''),
      pending: done,
      data: { commandId, mode: started.mode ?? null },
    }
  }

  /** 绘制态下的文本输入：选项关键字优先，其次坐标。 */
  function feedAxisDraw(text) {
    const target = viewport()
    if (target === null) return fail('结构视口尚未就绪')
    const raw = typeof text === 'string' ? text : ''
    const trimmed = raw.trim()
    const state = axisState()
    if (state === null) return fail('轴线绘制状态已丢失；请重新输入 AX')

    if (trimmed === '') {
      return applyAxisEvent(target.axisDrawFinish?.(), '完成')
    }
    const keyword = parseAxisKeyword(trimmed)
    if (keyword === 'cancel') {
      target.axisDrawCancel?.()
      return { ok: true, executed: true, message: '已取消轴线命令' }
    }
    if (keyword === 'undo') {
      return applyAxisEvent(target.axisDrawUndoPoint?.(), '放弃上一点')
    }
    if (keyword === 'close') {
      if (state.mode !== 'axis-polyline') {
        return fail('只有多段线可以闭合；直线 / 圆弧请按 Enter 完成')
      }
      return applyAxisEvent(target.axisDrawClose?.(), '闭合')
    }
    if (keyword === 'finish') {
      return applyAxisEvent(target.axisDrawFinish?.(), '完成')
    }
    if (keyword === 'all') {
      return fail('「全部」只用于 AXD；当前正在绘制轴线')
    }

    const parsed = parseAxisAlignment(trimmed, inputContext())
    if (parsed.ok !== true) return fail(parsed.reason)
    if (typeof target.axisDrawAddPoint !== 'function') {
      return fail('视口没有轴线落点入口（版本不匹配）')
    }
    return applyAxisEvent(target.axisDrawAddPoint(parsed.point), '落点')
  }

  function applyAxisEvent(result, label) {
    if (result === null || typeof result !== 'object') {
      return { ok: true, executed: true }
    }
    if (result.ok === false) {
      return fail(result.message ?? `${label}失败`)
    }
    return { ok: true, executed: true }
  }

  /* ─────────────────────── AXIMP ─────────────────────── */

  /**
   * `AXIMP`：打开导入对话框，**不进入绘制态**。
   *
   * 返回 `executed: true` 但窗口是后续交互的入口，不需要 `pending`——
   * 命令服务不应阻塞在模态/非模态窗口上（与变形放大倍数对话框同一语义）。
   */
  function startAxesImport() {
    if (openImportDialog === null) {
      return fail(
        '导入轴网不可用：当前宿主没有注入对话框能力（需要 api.openDialogShell / api.openDialog）',
      )
    }
    let dialog = null
    try {
      dialog = openImportDialog()
    } catch (error) {
      return fail(
        `导入轴网窗口打不开：${error instanceof Error ? error.message : String(error)}`,
      )
    }
    if (dialog === null || dialog === undefined) {
      return fail('导入轴网窗口打不开：当前宿主没有对话框能力')
    }
    lastCommandId = AXES_IMPORT_COMMAND_ID
    append('info', '已打开导入轴网窗口')
    return {
      ok: true,
      executed: true,
      output: '已打开导入轴网窗口',
      data: { commandId: AXES_IMPORT_COMMAND_ID },
    }
  }

  /* ─────────────────────── AXD ─────────────────────── */

  function showAxdPrompt() {
    if (pendingAxd === null) return
    const count = pendingAxd.ids.length
    const message =
      count > 0
        ? `将删除 ${count} 条轴线；Enter 确认，输入 全部 删除全部，Esc 取消`
        : '没有选中轴线；输入 全部 删除全部，Esc 取消'
    const prompt = promptOf()
    lastPromptText = message
    try {
      prompt?.command?.(message, {
        options: [
          {
            label: '确认删除',
            onSelect: () => {
              void confirmAxd()
            },
          },
          {
            label: '全部',
            onSelect: () => {
              void deleteAllAxes()
            },
          },
          { label: '取消', onSelect: cancelAxd },
        ],
        cancel: cancelAxd,
      })
    } catch {
      // 视口未挂载：输入框仍可确认。
    }
    append('info', message)
  }

  function startAxd() {
    let ids = []
    try {
      const selected = selectionOf()
      ids = Array.isArray(selected)
        ? selected.filter((id) => Number.isInteger(id) && id > 0)
        : []
    } catch {
      ids = []
    }
    pendingAxd = { ids: [...new Set(ids)] }
    lastCommandId = 'AXD'
    showAxdPrompt()
    return { ok: true, executed: true, data: { ids: pendingAxd.ids } }
  }

  function cancelAxd() {
    if (pendingAxd === null) return { ok: true }
    pendingAxd = null
    idlePrompt()
    append('result', '已取消删除轴线')
    return { ok: true, message: '已取消删除轴线' }
  }

  async function deleteAxes(ids) {
    const list = Array.isArray(ids) ? ids.filter((id) => Number.isInteger(id) && id > 0) : []
    if (list.length === 0) return fail('没有可删除的轴线（先点选/框选，或输入 全部）')
    const removed = []
    for (const id of list) {
      const result = await deleteAxis(id)
      if (result === null || result.ok !== true) {
        const message =
          result !== null && typeof result.message === 'string' && result.message !== ''
            ? result.message
            : `删除轴线 #${id} 失败`
        return fail(
          removed.length > 0
            ? `${message}（已删除 ${removed.map((item) => `#${item}`).join('、')}；每条 DELETE 是一条 undo）`
            : message,
        )
      }
      removed.push(id)
    }
    pendingAxd = null
    await refreshAfterWrite()
    idlePrompt()
    const message =
      removed.length === 1 ? `已删除轴线 #${removed[0]}` : `已删除 ${removed.length} 条轴线`
    announce(message)
    return { ok: true, executed: true, output: message, data: { removed } }
  }

  async function confirmAxd() {
    const ids = pendingAxd?.ids ?? []
    return deleteAxes(ids)
  }

  async function deleteAllAxes() {
    const listed = await listAxes()
    if (listed === null || listed.ok !== true) {
      return fail(
        listed !== null && typeof listed.message === 'string'
          ? listed.message
          : '读取轴线列表失败',
      )
    }
    const ids = (Array.isArray(listed.axes) ? listed.axes : [])
      .map((axis) => (axis !== null && typeof axis === 'object' ? axis.id : undefined))
      .filter((id) => Number.isInteger(id) && id > 0)
    return deleteAxes(ids)
  }

  function feedAxd(text) {
    const trimmed = typeof text === 'string' ? text.trim() : ''
    if (trimmed === '') return confirmAxd()
    const keyword = parseAxisKeyword(trimmed)
    if (keyword === 'cancel') return cancelAxd()
    if (keyword === 'all') {
      return deleteAllAxes()
    }
    if (trimmed === '确认' || trimmed === '确认删除' || trimmed === 'yes' || trimmed === 'y') {
      return confirmAxd()
    }
    return fail('AXD 只接受 Enter 确认 / 全部 / 取消')
  }

  /* ─────────────────────── AXLS / 帮助 ─────────────────────── */

  function formatAxisLine(axis) {
    const id = axis !== null && typeof axis === 'object' && Number.isInteger(axis.id) ? axis.id : '?'
    const name =
      axis !== null && typeof axis === 'object' && typeof axis.name === 'string' && axis.name.trim() !== ''
        ? axis.name.trim()
        : '（未命名）'
    const kind =
      axis !== null && typeof axis === 'object' && axis.curve !== null && typeof axis.curve === 'object'
        ? String(axis.curve.kind ?? '?')
        : '?'
    const visible = axis !== null && typeof axis === 'object' && axis.visible === false ? '隐藏' : '可见'
    return `#${id} ${name} ${kind} ${visible}`
  }

  async function listAxisCommand() {
    const listed = await listAxes()
    if (listed === null || listed.ok !== true) {
      return fail(listed !== null && typeof listed.message === 'string' ? listed.message : '读取轴线列表失败')
    }
    const axes = Array.isArray(listed.axes) ? listed.axes : []
    const header = `轴线 ${axes.length} 条（nextAxisId=${String(listed.nextAxisId ?? '?')}）`
    const lines = [header, ...axes.map((axis) => formatAxisLine(axis))]
    const output = lines.join('\n')
    append('result', output)
    announce(`共 ${axes.length} 条轴线（详见命令历史）`)
    lastCommandId = 'AXLS'
    return { ok: true, executed: true, output, data: { count: axes.length, axes } }
  }

  function fallbackHelp(query) {
    const target = typeof query === 'string' ? query.trim().toLowerCase() : ''
    const lines = []
    for (const command of COMMANDS) {
      const aliases = Array.isArray(command.aliases) ? command.aliases.join(' / ') : ''
      const steps = Array.isArray(command.meta?.steps) ? command.meta.steps.join(' → ') : ''
      const options = Array.isArray(command.meta?.options) ? command.meta.options.join(' / ') : ''
      const matches =
        target === '' ||
        command.id.toLowerCase() === target ||
        (Array.isArray(command.aliases) && command.aliases.includes(target))
      if (!matches) continue
      lines.push(
        `${command.id}${aliases === '' ? '' : `（${aliases}）`}  ${command.title}` +
          (steps === '' ? '' : `\n  步骤：${steps}`) +
          (options === '' ? '' : `\n  选项：${options}`),
      )
    }
    if (lines.length === 0) return `没有匹配的命令「${query}」。输入 ? 查看全部命令。`
    return `${lines.join('\n')}\n\n键位：进入命令后按 Enter 完成、Esc 取消；坐标为 x,y / @dx,dy / 距离<角度。`
  }

  function showHelp(query) {
    let output = null
    if (helpOf !== null) {
      try {
        output = helpOf(typeof query === 'string' ? query : '')
      } catch (error) {
        output = null
        notify(`读取命令帮助失败：${error instanceof Error ? error.message : String(error)}`, 'warn')
      }
    }
    if (typeof output !== 'string' || output.trim() === '') output = fallbackHelp(query)
    append('info', output)
    announce('帮助已输出到命令历史（?命令 查看单条）')
    return { ok: true, executed: false, output }
  }

  /* ─────────────────────── 命令入口 ─────────────────────── */

  function commandIdOf(request) {
    const raw = typeof request?.text === 'string' ? request.text.trim() : ''
    const first = raw === '' ? '' : raw.split(/\s+/u)[0]
    return (
      resolveAxesImportCommandId(first) ??
      resolveAxesImportCommandId(request?.commandId) ??
      resolveAxesImportCommandId(request?.parse?.command?.value) ??
      resolveAxisCommandId(first) ??
      resolveAxisCommandId(request?.commandId) ??
      resolveAxisCommandId(request?.parse?.command?.value)
    )
  }

  function startCommand(commandId) {
    if (commandId === AXES_IMPORT_COMMAND_ID) return startAxesImport()
    if (commandId === 'AXD') return startAxd()
    if (commandId === 'AXLS') return listAxisCommand()
    if (axisDrawModeOf(commandId) === null) {
      return fail(`未知命令：${commandId}。输入 ? 查看帮助`)
    }
    return startAxisCommand(commandId)
  }

  async function execute(request) {
    if (disposed) return fail('结构命令 provider 已卸载')
    const raw = typeof request?.text === 'string' ? request.text : ''
    const text = raw.trim()
    append('echo', raw)
    if (text.startsWith('?')) return showHelp(text.slice(1).trim())
    if (activeDraw !== null) return feedAxisDraw(text)
    if (pendingAxd !== null) return feedAxd(text)
    if (text === '') {
      if (lastCommandId === null) {
        return fail('输入命令：AX / AXP / AXA / AXD / AXLS / AXIMP，或输入 ? 查看帮助')
      }
      return startCommand(lastCommandId)
    }
    const commandId = commandIdOf(request)
    if (commandId === null) {
      return fail(`未知命令：${text.split(/\s+/u)[0] ?? text}。输入 ? 查看帮助`)
    }
    return startCommand(commandId)
  }

  function cancel() {
    if (pendingAxd !== null) return cancelAxd()
    if (activeDraw !== null) {
      const target = viewport()
      if (target !== null && typeof target.axisDrawCancel === 'function') target.axisDrawCancel()
      return { ok: true, message: '已取消轴线命令' }
    }
    return { ok: true }
  }

  const provider = {
    id: STRUCT_COMMAND_PROVIDER_ID,
    label: '结构',
    historyContext: STRUCT_COMMAND_HISTORY_CONTEXT,

    commands: () => COMMANDS,

    /** 只解析，不执行：输出 `extensions.struct`（坐标/关键字），供执行器复用。 */
    parse(context) {
      const raw = typeof context?.raw === 'string' ? context.raw : ''
      const trimmed = raw.trim()
      const state = axisState()
      const points = Array.isArray(state?.points) ? state.points : []
      const from = points[points.length - 1]
      const cursor = Array.isArray(state?.cursor) ? state.cursor : undefined
      let direction
      if (from !== undefined && cursor !== undefined) {
        direction = [cursor[0] - from[0], cursor[1] - from[1], cursor[2] - from[2]]
      } else if (points.length >= 2) {
        const previous = points[points.length - 2]
        direction = [from[0] - previous[0], from[1] - previous[1], from[2] - previous[2]]
      }
      const keyword = parseAxisKeyword(trimmed)
      const point =
        trimmed === '' || trimmed.startsWith('?') || keyword !== null || activeDraw === null
          ? null
          : parseAxisAlignment(trimmed, {
              from,
              direction,
              z: from !== undefined ? from[2] : 0,
            })
      return {
        struct: {
          text: trimmed,
          keyword,
          point,
          commandId: resolveAxisCommandId(trimmed) ?? null,
          drawing: activeDraw !== null,
          pendingAxd: pendingAxd !== null,
        },
      }
    },

    execute,

    cancel,

    /** 帮助内容来自命令服务注册表（`context.entries` / `format`）。 */
    help(context) {
      if (context === null || typeof context !== 'object') return null
      const { entries, query, keymap, format } = context
      if (!Array.isArray(entries) || entries.length === 0) return null
      if (format === null || typeof format !== 'object') return null
      const footer = `键位：${keymap} · 坐标为 x,y / @dx,dy / 距离<角度；命令中 Enter 完成、Esc 取消`
      if (query === '') {
        return format.list(entries, { footer })
      }
      const exact = format.resolve(entries, query)
      if (exact !== null) {
        return `${format.detail(exact)}\n\n${footer}`
      }
      const matches = format.search(entries, query)
      if (!Array.isArray(matches) || matches.length === 0) {
        return `没有匹配的命令「${query}」。输入 ? 查看全部命令。`
      }
      return format.list(matches, { groups: false, footer })
    },

    dock: {
      tab: {
        id: STRUCT_COMMAND_DOCK_TAB_ID,
        key: STRUCT_COMMAND_DOCK_TAB_KEY,
        title: '命令',
        order: 90,
      },
      layout: 'split',
      ariaLabel: '命令输入',
      label: '命令:',
      hint:
        keymapText !== ''
          ? `${keymapText} · 坐标 x,y / @dx,dy / 距离<角度`
          : '坐标 x,y / @dx,dy / 距离<角度 · Enter 完成 · Esc 取消',
      placeholder: 'AX / AXP / AXA / AXD / AXLS / AXIMP',
      chips: [
        { label: '完成', action: 'finish' },
        { label: '取消', action: 'cancel' },
      ],
      subscribe(nextSink) {
        sink = nextSink
        return () => {
          if (sink === nextSink) sink = null
        }
      },
      initialPrompt() {
        if (lastPromptText !== '') {
          return { text: lastPromptText, active: true }
        }
        return null
      },
    },

    /** 卸载时清掉计时器与 dock 引用；绘制态由视口自己的 dispose 取消。 */
    dispose() {
      disposed = true
      clearPromptTimer()
      sink = null
      pendingAxd = null
      if (activeDraw !== null) {
        const target = viewport()
        if (target !== null && typeof target.axisDrawCancel === 'function') target.axisDrawCancel()
        activeDraw = null
      }
    },
  }

  // `postAxis` 的 fetch 注入：单测可以只给 `fetchImpl`，不必重新写一套 commit。
  provider.__test = {
    postAxis: (curve) => postAxis(curve),
    getAxes: () => getAxes(),
    removeAxis: (id) => removeAxis(id),
    formatAxisLine,
  }

  return provider
}
