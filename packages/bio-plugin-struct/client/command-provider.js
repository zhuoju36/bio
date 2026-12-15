/**
 * 结构专业的 `CommandProvider`（ADR-0070 M2）。
 *
 * 与 `bio-plugin-cad` / `bio-plugin-cad3d` 的 provider **同一契约**，但不复用
 * 它们的执行器：
 *
 *  - `commands()`：9 条轴网命令（`AX` / `AXP` / `AXA` / `AXD` / `AXLS` /
 *    `AXIMP` / `AXMOVE` / `AXROTATE` / `AXMIRROR`）的唯一声明；步骤/选项放在
 *    `meta`（`bio-command` 只透传，不解释）；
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
 * ## 写入：一次命令 = 一条 undo
 *
 * 直线/多段线/圆弧（含三点弧）在点序完成后由 `commitAxis` 发**一次**
 * `POST /api/struct/axes`（服务端一条请求 = 一条 undo）。失败时视口保留已输入
 * 点并显示服务端原文，重试不会写半条。
 *
 * 批量删除 / 批量修改走 M1 之后的集合端点：`DELETE /api/struct/axes {ids}` 与
 * `PATCH /api/struct/axes {updates}`。多选删除、`AXMOVE/AXROTATE/AXMIRROR` 都是
 * **一次请求 = 一条 undo**，不再逐条 DELETE / PATCH。
 *
 * ## 变换命令（AXMOVE / AXROTATE / AXMIRROR）
 *
 * 先读选中集合，在落点阶段收文本坐标（绝对 / 相对 / 极坐标 / 直接距离），再
 * 用纯函数 `axes-transform.js` 逐条算新曲线，最后**一次**批量 PATCH 写回。
 * 鼠标落点不进入变换会话（当前只收坐标文本）——这样命令决策全在 provider 里，
 * 不依赖视口的轴绘状态机，Node 单测能逐条钉住。
 *
 * ## 为什么不 import 视口 / store
 *
 * `viewportOf` / `commitAxis` / `listAxes` / `deleteAxis` / `patchAxes` /
 * `selectionOf` / `refresh` 全部由 `client/index.js` 注入。这样 provider 可以在
 * Node 里用假视口与假 fetch 单测，不需要 three / DOM，也不会形成
 * viewport → command-provider → viewport 的环。
 */

import {
  AXIS_COMMAND_ALIASES,
  AXIS_COMMAND_IDS,
  addAxisPoint,
  axisDistance,
  axisDrawModeOf,
  cancelAxisDraw,
  closeAxisPolyline,
  finishAxisDraw,
  parseAxisAlignment,
  parseAxisKeyword,
  resolveAxisCommandId,
  undoAxisPoint,
} from './axis-draw.js'
import {
  mirrorCurve,
  rotateCurve,
  translateCurve,
} from './axes-transform.js'

/** provider 的稳定 id（命令服务的 provider 键）。 */
export const STRUCT_COMMAND_PROVIDER_ID = 'struct'

const STRUCT_COMMAND_DOCK_DEFAULT_OPTIONS = Object.freeze([
  { label: '? 帮助', value: '?', run: 'help', title: '列出结构命令与快捷键' },
  { label: 'AX', value: 'AX', title: '直线轴线（AX / axis）' },
  { label: 'AXP', value: 'AXP', title: '多段轴线（AXP）' },
  { label: 'AXA', value: 'AXA', title: '圆弧轴线 / 三点弧（AXA）' },
  { label: 'AXD', value: 'AXD', title: '删除轴线（AXD）' },
  { label: 'AXLS', value: 'AXLS', title: '列出轴线（AXLS）' },
  { label: 'AXIMP', value: 'AXIMP', title: '导入轴网（AXIMP）' },
  { label: 'REFIMP', value: 'REFIMP', title: '导入参照（REFIMP）' },
  { label: 'REFMGR', value: 'REFMGR', title: '参照管理（REFMGR）' },
  { label: 'AXMOVE', value: 'AXMOVE', title: '平移选中轴线（AXMOVE）' },
  { label: 'AXROTATE', value: 'AXROTATE', title: '旋转选中轴线（AXROTATE）' },
  { label: 'AXMIRROR', value: 'AXMIRROR', title: '镜像选中轴线（AXMIRROR）' },
])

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

/**
 * 「导入参照」「参照管理」命令 id（`REFIMP` / `REFMGR`）。
 *
 * 与 `AXIMP` 同一语义：执行只打开对话框，不进入绘制态、不写结构文档。
 * 参照是只读显示层，命令本身不提交任何结构编辑。
 */
export const REFERENCE_IMPORT_COMMAND_ID = 'REFIMP'
export const REFERENCE_MANAGER_COMMAND_ID = 'REFMGR'
export const REFERENCE_IMPORT_ALIASES = Object.freeze(['refimp', 'refimport'])
export const REFERENCE_MANAGER_ALIASES = Object.freeze(['refmgr', 'refmanager'])

/** 解析 `REFIMP` / `REFMGR` 及别名；其它输入返回 null。 */
function resolveReferenceCommandId(raw) {
  if (typeof raw !== 'string') return null
  const value = raw.trim().toLowerCase()
  if (value === 'refimp' || value === 'refimport') return REFERENCE_IMPORT_COMMAND_ID
  if (value === 'refmgr' || value === 'refmanager') return REFERENCE_MANAGER_COMMAND_ID
  return null
}

/** 解析 `AXIMP` / `aximport`；其它输入返回 `null`（交给轴线命令表）。 */
function resolveAxesImportCommandId(raw) {
  if (typeof raw !== 'string') return null
  const value = raw.trim().toLowerCase()
  return value === 'aximp' || value === 'aximport' ? AXES_IMPORT_COMMAND_ID : null
}

/**
 * 三条**选择集**变换命令的稳定 id（`axis-draw.js` 不认识它们：不进入绘制态）。
 *
 * 与 `AXA` 的三点弧变体一样，命令 id 是稳定契约，别名只服务于补全/帮助。
 */
export const AXIS_TRANSFORM_COMMAND_IDS = Object.freeze({
  move: 'AXMOVE',
  rotate: 'AXROTATE',
  mirror: 'AXMIRROR',
})

/** 变换命令别名（大小写不敏感）。 */
export const AXIS_TRANSFORM_ALIASES = Object.freeze({
  AXMOVE: Object.freeze(['axmove', 'move']),
  AXROTATE: Object.freeze(['axrotate', 'rotate', 'rot']),
  AXMIRROR: Object.freeze(['axmirror', 'mirror', 'mir']),
})

/** 解析变换命令 id / 别名；不是变换命令返回 `null`。 */
export function resolveTransformCommandId(raw) {
  if (typeof raw !== 'string') return null
  const key = raw.trim().toUpperCase()
  if (key === '') return null
  for (const [id, aliases] of Object.entries(AXIS_TRANSFORM_ALIASES)) {
    if (id === key || aliases.includes(key.toLowerCase())) return id
  }
  return null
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
    description: '圆心/半径/起止角四步圆弧，或输入 3P 用三点弧',
    keywords: ['arc', '3p', '三点弧', '轴线', '圆弧'],
    meta: {
      kind: 'axis',
      curve: 'arc',
      steps: ['指定圆心', '指定半径', '指定起始角', '指定终止角'],
      options: ['三点弧（3P）', '放弃'],
      variants: [
        { id: 'center-radius', label: '圆心/半径/起止角', steps: ['指定圆心', '指定半径', '指定起始角', '指定终止角'] },
        { id: 'three-point', label: '三点弧', keys: ['3p', '三点弧'], steps: ['指定起点', '指定弧上一点', '指定终点'] },
      ],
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
  {
    id: AXIS_TRANSFORM_COMMAND_IDS.move,
    title: '移动轴线',
    aliases: AXIS_TRANSFORM_ALIASES.AXMOVE,
    group: 'struct.axis',
    order: 70,
    description: '平移选中的轴线：基点 → 第二点（一次批量写入 = 一条 undo）',
    keywords: ['move', 'translate', '轴线', '移动', '平移'],
    meta: {
      kind: 'axes-transform',
      transform: 'move',
      curve: null,
      steps: ['先选择轴线', '指定基点', '指定第二点'],
      options: ['放弃上一点'],
      requiresSelection: true,
    },
  },
  {
    id: AXIS_TRANSFORM_COMMAND_IDS.rotate,
    title: '旋转轴线',
    aliases: AXIS_TRANSFORM_ALIASES.AXROTATE,
    group: 'struct.axis',
    order: 80,
    description: '绕基点的世界 Z 轴逆时针旋转选中轴线：基点 → 角度（度）',
    keywords: ['rotate', '轴线', '旋转'],
    meta: {
      kind: 'axes-transform',
      transform: 'rotate',
      curve: null,
      steps: ['先选择轴线', '指定基点', '指定角度（度，逆时针）'],
      options: ['放弃上一点'],
      requiresSelection: true,
    },
  },
  {
    id: AXIS_TRANSFORM_COMMAND_IDS.mirror,
    title: '镜像轴线',
    aliases: AXIS_TRANSFORM_ALIASES.AXMIRROR,
    group: 'struct.axis',
    order: 90,
    description: '沿世界 XY 平面内的一条直线镜像选中轴线：第一点 → 第二点',
    keywords: ['mirror', '轴线', '镜像'],
    meta: {
      kind: 'axes-transform',
      transform: 'mirror',
      curve: null,
      steps: ['先选择轴线', '指定镜像线第一点', '指定镜像线第二点'],
      options: ['放弃上一点'],
      requiresSelection: true,
    },
  },
  {
    id: REFERENCE_IMPORT_COMMAND_ID,
    title: '导入参照',
    aliases: REFERENCE_IMPORT_ALIASES,
    group: 'struct.reference',
    order: 100,
    description: '把 DXF / DWG 作为只读参照叠加到三维视口（链接外部文件 / 复制到项目）',
    keywords: ['reference', 'ref', 'dxf', 'dwg', '参照', '导入'],
    meta: {
      kind: 'reference-import',
      steps: ['打开导入参照窗口'],
      options: [],
    },
  },
  {
    id: REFERENCE_MANAGER_COMMAND_ID,
    title: '参照管理',
    aliases: REFERENCE_MANAGER_ALIASES,
    group: 'struct.reference',
    order: 110,
    description: '列出参照：显示 / 隐藏、改颜色、删除、查看缺失文件',
    keywords: ['reference', 'ref', 'manage', '参照', '管理'],
    meta: {
      kind: 'reference-manager',
      steps: ['打开参照管理窗口'],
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
 *   deleteAxes?: (ids: number[]) => Promise<{ok:boolean, removedIds?:number[], message?:string}>,
 *   patchAxes?: (updates: {id:number, patch:object}[]) => Promise<{ok:boolean, message?:string}>,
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
  /**
   * 打开参照对话框（由 `client/index.js` 注入；与轴网导入同一注入方式）。
   * provider 不 import 对话框 / DOM，Node 单测只测命令语义。
   */
  const openReferenceImport =
    typeof source.openReferenceImport === 'function' ? source.openReferenceImport : null
  const openReferenceManager =
    typeof source.openReferenceManager === 'function' ? source.openReferenceManager : null

  const commitAxis =
    typeof source.commitAxis === 'function'
      ? source.commitAxis
      : (curve) => postAxis(curve, fetchImpl)
  const listAxes =
    typeof source.listAxes === 'function' ? source.listAxes : () => getAxes(fetchImpl)
  const deleteAxis =
    typeof source.deleteAxis === 'function' ? source.deleteAxis : (id) => removeAxis(id, fetchImpl)
  const deleteAxes =
    typeof source.deleteAxes === 'function'
      ? source.deleteAxes
      : (ids) => removeAxes(ids, fetchImpl)
  const patchAxes =
    typeof source.patchAxes === 'function'
      ? source.patchAxes
      : (updates) => patchAxesRequest(updates, fetchImpl)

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
  /**
   * 当前的变换会话：`{commandId, kind, ids, axes, points}`。
   *
   * `axes` 是开始时读到的完整轴线（id → axis），写回时按 id 对应；`points` 是
   * 已收的点：第 1 个是基点 / 镜像线第一点，第 2 个（收到即写回）是第二点 /
   * 方向点。`points.length === 0` 就是"还在等基点"的阶段。
   */
  let pendingTransform = null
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

  const buildIdleDockPrompt = () => ({
    text:
      keymapText !== ''
        ? `${keymapText} · 坐标 x,y / @dx,dy / 距离<角度`
        : '输入命令，或点击右侧选项 · Enter 完成 · Esc 取消',
    active: true,
    chips: STRUCT_COMMAND_DOCK_DEFAULT_OPTIONS.map((opt) => ({
      label: opt.label,
      title: opt.title,
      className: 'bio-cmd-dock-chip',
      onClick: () => {
        if (opt.run === 'help') {
          if (sink !== null && typeof sink.submit === 'function') sink.submit('?')
          else void execute({ text: '?' })
          return
        }
        if (sink !== null && typeof sink.insertText === 'function') {
          sink.insertText(opt.value)
        } else {
          void execute({ text: opt.value })
        }
      },
    })),
  })

  const buildActiveDockPrompt = (text) => ({
    text,
    active: true,
    chips: [
      {
        label: '完成',
        action: 'finish',
        className: 'bio-cmd-dock-chip',
        onClick: () => {
          void execute({ text: '' })
        },
      },
      {
        label: '取消',
        action: 'cancel',
        className: 'bio-cmd-dock-chip',
        onClick: () => {
          void cancel()
        },
      },
    ],
  })

  const idlePrompt = () => {
    clearPromptTimer()
    lastPromptText = ''
    try {
      promptOf()?.idle?.()
    } catch {
      // 视口已销毁：没有可收起的提示条。
    }
    try {
      sink?.setPrompt?.(buildIdleDockPrompt())
    } catch {
      // dock 未挂载时静默跳过。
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

  /**
   * 批量删除：`DELETE /api/struct/axes {ids}`（一条请求 = 一条 undo）。
   *
   * 服务端全有或全无：任一 id 不存在 → 404 且一条都不删。客户端不做
   * "先删前几条再报错"的部分成功，错误原文直接回给用户。
   */
  async function removeAxes(ids, fetchImplOverride = null) {
    const impl = fetchImplOverride ?? fetchImpl
    const list = Array.isArray(ids) ? ids.filter((id) => Number.isInteger(id) && id > 0) : []
    if (list.length === 0) return { ok: false, message: '没有可删除的轴线 id' }
    if (impl === null) return { ok: false, message: '当前环境没有 fetch' }
    const result = await requestJson(
      '/api/struct/axes',
      { method: 'DELETE', body: JSON.stringify({ ids: list }) },
      impl,
    )
    if (!result.ok || result.json?.ok !== true) {
      return { ok: false, message: errorTextOf(result, `批量删除 ${list.length} 条轴线失败`) }
    }
    return {
      ok: true,
      removedIds: Array.isArray(result.json.removedIds) ? result.json.removedIds : list,
      remaining: Number.isInteger(result.json.remaining) ? result.json.remaining : undefined,
    }
  }

  /**
   * 批量修改：`PATCH /api/struct/axes {updates}`（一条请求 = 一条 undo）。
   *
   * 变换命令把每条选中轴线的新曲线放进一次请求；服务端全有或全无。
   */
  async function patchAxesRequest(updates, fetchImplOverride = null) {
    const impl = fetchImplOverride ?? fetchImpl
    const list = Array.isArray(updates) ? updates : []
    if (list.length === 0) return { ok: false, message: '没有要修改的轴线' }
    if (impl === null) return { ok: false, message: '当前环境没有 fetch' }
    const result = await requestJson(
      '/api/struct/axes',
      { method: 'PATCH', body: JSON.stringify({ updates: list }) },
      impl,
    )
    if (!result.ok || result.json?.ok !== true) {
      return { ok: false, message: errorTextOf(result, `批量修改 ${list.length} 条轴线失败`) }
    }
    return {
      ok: true,
      axes: Array.isArray(result.json.axes) ? result.json.axes : [],
    }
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
    if (keyword === 'three-point') {
      if (state.mode !== 'axis-arc') {
        return fail('「三点弧」只用于 AXA 圆弧命令；当前是其它轴线命令')
      }
      if (typeof target.axisDrawSetVariant !== 'function') {
        return fail('视口没有三点弧切换入口（版本不匹配）')
      }
      const switched = target.axisDrawSetVariant('three-point')
      if (switched !== null && typeof switched === 'object' && switched.ok === false) {
        return fail(switched.message ?? '切换三点弧失败')
      }
      announce('已切换为三点弧：依次指定起点、弧上一点、终点')
      return { ok: true, executed: true, data: { variant: 'three-point' } }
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

  /* ─────────────────────── REFIMP / REFMGR ─────────────────────── */

  /**
   * 打开参照对话框（导入 / 管理）——与 `AXIMP` 同一语义：只打开窗口，
   * 不进入绘制态，不写结构文档。参照是只读显示层。
   */
  function startReferenceDialog(kind) {
    const isImport = kind === 'import'
    const label = isImport ? '导入参照' : '参照管理'
    const commandId = isImport ? REFERENCE_IMPORT_COMMAND_ID : REFERENCE_MANAGER_COMMAND_ID
    const opener = isImport ? openReferenceImport : openReferenceManager
    if (opener === null) {
      return fail(
        `${label}不可用：当前宿主没有注入对话框能力（需要 api.openDialogShell / api.openDialog）`,
      )
    }
    let dialog = null
    try {
      dialog = opener()
    } catch (error) {
      return fail(`${label}窗口打不开：${error instanceof Error ? error.message : String(error)}`)
    }
    if (dialog === null || dialog === undefined) {
      return fail(`${label}窗口打不开：当前宿主没有对话框能力`)
    }
    lastCommandId = commandId
    append('info', `已打开${label}窗口`)
    return {
      ok: true,
      executed: true,
      output: `已打开${label}窗口`,
      data: { commandId },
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

  /**
   * 删除选中的轴线。
   *
   * **一条请求 = 一条 undo**：单选走既有单条端点（保持原回执与 URL），多选与
   * 「全部」走集合端点 `DELETE /api/struct/axes {ids}`——不再发 N 次单条
   * DELETE（那会产生 N 条撤销步，用户按一次 Ctrl+Z 只回退一条）。
   * 失败零写入：批量端点全有或全无，错误原文直接回给用户。
   */
  async function deleteSelectedAxes(ids) {
    const list = Array.isArray(ids) ? ids.filter((id) => Number.isInteger(id) && id > 0) : []
    if (list.length === 0) return fail('没有可删除的轴线（先点选/框选，或输入 全部）')
    const unique = [...new Set(list)]
    const result =
      unique.length === 1
        ? await deleteAxis(unique[0])
        : await deleteAxes(unique)
    if (result === null || result.ok !== true) {
      const message =
        result !== null && typeof result.message === 'string' && result.message !== ''
          ? result.message
          : unique.length === 1
            ? `删除轴线 #${unique[0]} 失败`
            : `删除 ${unique.length} 条轴线失败`
      return fail(message)
    }
    pendingAxd = null
    await refreshAfterWrite()
    idlePrompt()
    const message =
      unique.length === 1 ? `已删除轴线 #${unique[0]}` : `已删除 ${unique.length} 条轴线`
    announce(message)
    return {
      ok: true,
      executed: true,
      output: message,
      data: { removed: unique, batch: unique.length > 1 },
    }
  }

  async function confirmAxd() {
    const ids = pendingAxd?.ids ?? []
    return deleteSelectedAxes(ids)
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
    return deleteSelectedAxes(ids)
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

  /* ─────────────────────── 变换（AXMOVE / AXROTATE / AXMIRROR） ─────────────────────── */

  const PLAIN_NUMBER = /^[+-]?(?:\d+(?:\.\d*)?|\.\d+)(?:[eE][+-]?\d+)?$/u

  /** 0° / 360° 的整数倍不产生几何变化，不该占一条撤销步。 */
  function isZeroRotation(angleRad) {
    const twoPi = Math.PI * 2
    const normalized = ((angleRad % twoPi) + twoPi) % twoPi
    return normalized < 1e-12 || twoPi - normalized < 1e-12
  }

  function selectedAxisIds() {
    let selected = []
    try {
      selected = selectionOf()
    } catch {
      selected = []
    }
    return Array.isArray(selected)
      ? [...new Set(selected.filter((id) => Number.isInteger(id) && id > 0))]
      : []
  }

  /** 变换会话的提示条（步骤文本随命令与已收点数变化）。 */
  function showTransformPrompt() {
    if (pendingTransform === null) return
    const { commandId, ids, points } = pendingTransform
    const count = ids.length
    let message
    if (commandId === AXIS_TRANSFORM_COMMAND_IDS.rotate) {
      message =
        points.length === 0
          ? `AXROTATE 旋转轴线：指定基点（${count} 条轴线）`
          : 'AXROTATE 旋转轴线：指定角度（度，绕基点逆时针；也可点方向输入 x,y）'
    } else if (commandId === AXIS_TRANSFORM_COMMAND_IDS.mirror) {
      message =
        points.length === 0
          ? `AXMIRROR 镜像轴线：指定镜像线第一点（${count} 条轴线）`
          : 'AXMIRROR 镜像轴线：指定镜像线第二点（世界 XY 平面，Z 保持）'
    } else {
      message =
        points.length === 0
          ? `AXMOVE 移动轴线：指定基点（${count} 条轴线）`
          : 'AXMOVE 移动轴线：指定第二点（位移 = 第二点 - 基点）'
    }
    const prompt = promptOf()
    lastPromptText = message
    const options = []
    if (points.length > 0) {
      options.push({
        label: '放弃上一点',
        onSelect: () => {
          undoTransformPoint()
        },
      })
    }
    options.push({ label: '取消', onSelect: cancelTransform })
    try {
      prompt?.command?.(message, {
        hint: '坐标 x,y / @dx,dy / 距离<角度 · 移动鼠标后再输入纯数字 = 沿光标方向的距离 · Esc 取消',
        options,
        cancel: cancelTransform,
      })
    } catch {
      // 视口未挂载：输入框仍可继续。
    }
    append('info', message)
  }

  function cancelTransform() {
    if (pendingTransform === null) return { ok: true }
    pendingTransform = null
    idlePrompt()
    append('result', '已取消轴线变换')
    return { ok: true, message: '已取消轴线变换' }
  }

  function undoTransformPoint() {
    if (pendingTransform === null) return { ok: false, message: '当前不在轴线变换命令中' }
    pendingTransform.points = pendingTransform.points.slice(0, -1)
    showTransformPrompt()
    return { ok: true, executed: true, data: { remaining: pendingTransform.points.length } }
  }

  /** 变换会话的坐标上下文：上一点 + 鼠标方向（直接距离用）。 */
  function transformInputContext() {
    const points = Array.isArray(pendingTransform?.points) ? pendingTransform.points : []
    const from = points[points.length - 1]
    const target = viewport()
    let cursor = null
    if (target !== null && typeof target.pointerPoint === 'function') {
      try {
        cursor = target.pointerPoint() ?? null
      } catch {
        cursor = null
      }
    }
    const direction =
      from !== undefined && Array.isArray(cursor)
        ? [cursor[0] - from[0], cursor[1] - from[1], cursor[2] - from[2]]
        : undefined
    return { from, ...(direction === undefined ? {} : { direction }), z: from !== undefined ? from[2] : 0 }
  }

  /**
   * 开始一条变换命令：必须先有选中轴线。
   *
   * 轴线曲线在开始时读一次（之后用户可能继续画别的命令，但变换是一个连续的
   * 短会话）；写回时按 id 组织一次批量 PATCH。开始前校验 id 仍存在，避免用户
   * 点完两个点才收到 404。
   */
  async function startTransform(commandId) {
    const ids = selectedAxisIds()
    const label =
      commandId === AXIS_TRANSFORM_COMMAND_IDS.rotate
        ? 'AXROTATE'
        : commandId === AXIS_TRANSFORM_COMMAND_IDS.mirror
          ? 'AXMIRROR'
          : 'AXMOVE'
    if (ids.length === 0) {
      return fail(`先选择轴线：点选或框选至少一条轴线，再输入 ${label}`)
    }
    const listed = await listAxes()
    if (listed === null || listed.ok !== true) {
      return fail(
        listed !== null && typeof listed.message === 'string' && listed.message !== ''
          ? listed.message
          : '读取轴线列表失败',
      )
    }
    const axes = new Map()
    for (const axis of Array.isArray(listed.axes) ? listed.axes : []) {
      if (axis !== null && typeof axis === 'object' && Number.isInteger(axis.id)) {
        axes.set(axis.id, axis)
      }
    }
    const missing = ids.filter((id) => !axes.has(id))
    if (missing.length > 0) {
      return fail(
        `选中的轴线 ${missing.map((id) => `#${id}`).join('、')} 已不存在；请重新选择后再输入 ${label}`,
      )
    }
    pendingTransform = {
      commandId,
      kind:
        commandId === AXIS_TRANSFORM_COMMAND_IDS.rotate
          ? 'rotate'
          : commandId === AXIS_TRANSFORM_COMMAND_IDS.mirror
            ? 'mirror'
            : 'move',
      ids,
      axes,
      points: [],
    }
    lastCommandId = commandId
    showTransformPrompt()
    return { ok: true, executed: true, data: { commandId, ids } }
  }

  /** 应用一次变换：逐条算新曲线 → **一次**批量 PATCH → 刷新快照。 */
  async function applyTransform(resultOf, options = {}) {
    const session = pendingTransform
    if (session === null) return fail('当前不在轴线变换命令中')
    const updates = []
    const names = []
    for (const id of session.ids) {
      const axis = session.axes.get(id)
      if (axis === undefined) {
        return fail(`选中轴线 #${id} 已不存在；请重新选择`)
      }
      const transformed = resultOf(axis.curve)
      if (transformed.error !== undefined) {
        return fail(`轴线 #${id} 变换失败：${transformed.error}（未写入任何轴线）`)
      }
      updates.push({ id, patch: { curve: transformed.curve } })
      names.push(id)
    }
    const written = await patchAxes(updates)
    if (written === null || written.ok !== true) {
      return fail(
        written !== null && typeof written.message === 'string' && written.message !== ''
          ? written.message
          : '批量修改轴线失败',
      )
    }
    pendingTransform = null
    await refreshAfterWrite()
    idlePrompt()
    const verb =
      session.kind === 'rotate' ? '已旋转' : session.kind === 'mirror' ? '已镜像' : '已移动'
    const message = `${verb} ${names.length} 条轴线`
    announce(message)
    return {
      ok: true,
      executed: true,
      output: message,
      data: {
        ids: names,
        count: names.length,
        ...(options.angleRad === undefined ? {} : { angleRad: options.angleRad }),
      },
    }
  }

  /** 变换会话的文本输入（坐标 / 角度 / 关键字）。 */
  function feedTransform(text) {
    const session = pendingTransform
    if (session === null) return fail('当前不在轴线变换命令中')
    const trimmed = typeof text === 'string' ? text.trim() : ''
    if (trimmed === '') {
      return fail(
        session.points.length === 0
          ? '请先指定基点（坐标 x,y / @dx,dy / 距离<角度）'
          : session.commandId === AXIS_TRANSFORM_COMMAND_IDS.rotate
            ? '请输入旋转角度（度），例如 90'
            : '请指定下一点（坐标 x,y / @dx,dy / 距离<角度）',
      )
    }
    const keyword = parseAxisKeyword(trimmed)
    if (keyword === 'cancel') return cancelTransform()
    if (keyword === 'undo') return undoTransformPoint()

    // AXROTATE 的第二阶段：纯数字 = 角度（度），其它按"方向点"解析。
    if (
      session.commandId === AXIS_TRANSFORM_COMMAND_IDS.rotate &&
      session.points.length > 0 &&
      PLAIN_NUMBER.test(trimmed)
    ) {
      const degrees = Number(trimmed)
      if (!Number.isFinite(degrees)) return fail('旋转角度必须是有限数（度）')
      const pivot = session.points[0]
      const angleRad = (degrees * Math.PI) / 180
      if (isZeroRotation(angleRad)) {
        return fail('旋转角度不能为 0° 或 360° 的整数倍；几何没有变化，请换一个角度')
      }
      return applyTransform((curve) => rotateCurve(curve, pivot, angleRad), { angleRad })
    }

    const parsed = parseAxisAlignment(trimmed, transformInputContext())
    if (parsed.ok !== true) return fail(parsed.reason)

    if (session.points.length === 0) {
      session.points = [parsed.point]
      showTransformPrompt()
      return { ok: true, executed: true, data: { point: parsed.point } }
    }

    const base = session.points[0]
    const second = parsed.point
    if (session.commandId === AXIS_TRANSFORM_COMMAND_IDS.move) {
      const delta = [second[0] - base[0], second[1] - base[1], second[2] - base[2]]
      if (!(Math.hypot(delta[0], delta[1], delta[2]) > 1e-9)) {
        return fail('第二点与基点重合：位移为 0，请点另一个位置')
      }
      return applyTransform((curve) => translateCurve(curve, delta))
    }
    if (session.commandId === AXIS_TRANSFORM_COMMAND_IDS.rotate) {
      if (axisDistance(base, second) <= 1e-9) {
        return fail('方向点不能与基点重合；请输入角度（度）或另一个方向位置')
      }
      const angleRad = Math.atan2(second[1] - base[1], second[0] - base[0])
      if (isZeroRotation(angleRad)) {
        return fail('方向点与基点在同一 +X 方向（0°）；几何没有变化，请换一个方向')
      }
      return applyTransform((curve) => rotateCurve(curve, base, angleRad), { angleRad })
    }
    // AXMIRROR
    if (axisDistance(base, second) <= 1e-9) {
      return fail('镜像线第一点与第二点重合；请点两个不同的点')
    }
    return applyTransform((curve) => mirrorCurve(curve, base, second))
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
      resolveReferenceCommandId(first) ??
      resolveReferenceCommandId(request?.commandId) ??
      resolveReferenceCommandId(request?.parse?.command?.value) ??
      resolveAxesImportCommandId(first) ??
      resolveAxesImportCommandId(request?.commandId) ??
      resolveAxesImportCommandId(request?.parse?.command?.value) ??
      resolveTransformCommandId(first) ??
      resolveTransformCommandId(request?.commandId) ??
      resolveTransformCommandId(request?.parse?.command?.value) ??
      resolveAxisCommandId(first) ??
      resolveAxisCommandId(request?.commandId) ??
      resolveAxisCommandId(request?.parse?.command?.value)
    )
  }

  function startCommand(commandId) {
    if (commandId === AXES_IMPORT_COMMAND_ID) return startAxesImport()
    if (commandId === REFERENCE_IMPORT_COMMAND_ID) return startReferenceDialog('import')
    if (commandId === REFERENCE_MANAGER_COMMAND_ID) return startReferenceDialog('manager')
    if (commandId === 'AXD') return startAxd()
    if (commandId === 'AXLS') return listAxisCommand()
    if (resolveTransformCommandId(commandId) !== null) return startTransform(commandId)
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
    if (pendingTransform !== null) return feedTransform(text)
    if (text === '') {
      if (lastCommandId === null) {
        return fail(
          '输入命令：AX / AXP / AXA / AXD / AXLS / AXIMP / REFIMP / REFMGR / AXMOVE / AXROTATE / AXMIRROR，或输入 ? 查看帮助',
        )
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
    if (pendingTransform !== null) return cancelTransform()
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
      const pointContext =
        pendingTransform !== null
          ? transformInputContext()
          : { from, direction, z: from !== undefined ? from[2] : 0 }
      const point =
        trimmed === '' ||
        trimmed.startsWith('?') ||
        keyword !== null ||
        (activeDraw === null && pendingTransform === null)
          ? null
          : parseAxisAlignment(trimmed, pointContext)
      return {
        struct: {
          text: trimmed,
          keyword,
          point,
          commandId:
            resolveTransformCommandId(trimmed) ??
            resolveAxisCommandId(trimmed) ??
            null,
          drawing: activeDraw !== null,
          pendingAxd: pendingAxd !== null,
          pendingTransform: pendingTransform !== null,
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
        icon: '>',
        // AI 助手为 order 5，结果/问题/消息为 30/40/50；10 让「命令」排在 AI 之后第 2 位。
        order: 10,
        focusOnTyping: true,
      },
      layout: 'split',
      ariaLabel: '命令行',
      label: '>',
      hint: '',
      placeholder: '输入结构命令，如 AX / AXP / AXA / AXMOVE（? 帮助）',
      completionOnInput: true,
      pick: 'execute',
      chipDataRole: 'command-chip',
      showBadge: true,
      rootClassName: 'bio-cmd-dock',
      entryClassName: 'bio-cmd-dock-entry',
      classNames: {
        shell: 'bio-cmd-dock-shell',
        history: 'bio-cmd-dock-history',
        input: 'bio-cmd-dock-input',
        inputRow: 'bio-cmd-dock-input-row',
        completion: 'bio-cmd-dock-completion',
        side: 'bio-cmd-dock-side',
        sideTitle: 'bio-cmd-dock-side-title',
        chips: 'bio-cmd-dock-chips',
        split: 'bio-cmd-dock-vsplit',
        hint: 'bio-cmd-dock-hint',
        badge: 'bio-cmd-dock-badge',
      },
      roles: {
        dock: 'command-dock',
        history: 'command-history',
        input: 'struct-commandline',
        inputRow: 'command-input-row',
        completion: 'struct-commandline-completion',
        side: 'command-proposals',
        split: 'command-vsplit',
        hint: 'command-input-hint',
        badge: 'command-badge',
      },
      sidePanel: { title: '提示 / 选项' },
      chips: [
        { label: '完成', action: 'finish', className: 'bio-cmd-dock-chip' },
        { label: '取消', action: 'cancel', className: 'bio-cmd-dock-chip' },
      ],
      subscribe(nextSink) {
        sink = nextSink
        try {
          nextSink?.append?.(
            'hint',
            '结构命令栏已就绪：输入 ? 查看命令，或点击右侧快捷命令；Enter 执行，Esc 取消。',
          )
        } catch {
          // 忽略挂载前测试替身缺失
        }
        return () => {
          if (sink === nextSink) sink = null
        }
      },
      initialPrompt() {
        if (lastPromptText !== '') {
          return buildActiveDockPrompt(lastPromptText)
        }
        return buildIdleDockPrompt()
      },
    },

    /** 卸载时清掉计时器与 dock 引用；绘制态由视口自己的 dispose 取消。 */
    dispose() {
      disposed = true
      clearPromptTimer()
      sink = null
      pendingAxd = null
      pendingTransform = null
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
    removeAxes: (ids) => removeAxes(ids),
    patchAxes: (updates) => patchAxesRequest(updates),
    formatAxisLine,
  }

  return provider
}
