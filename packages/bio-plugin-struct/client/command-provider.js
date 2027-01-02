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

import { t } from './i18n.js'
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
  { get label() { return t('struct.auto.9fbaafae23') }, value: '?', run: 'help', get title() { return t('struct.auto.fab3d32b72') } },
  { label: 'AX', value: 'AX', get title() { return t('struct.auto.bc71286141') } },
  { label: 'AXP', value: 'AXP', get title() { return t('struct.auto.138c892c51') } },
  { label: 'AXA', value: 'AXA', get title() { return t('struct.auto.d724a5f805') } },
  { label: 'AXD', value: 'AXD', get title() { return t('struct.auto.35d00fa342') } },
  { label: 'AXLS', value: 'AXLS', get title() { return t('struct.auto.0f690ddbf9') } },
  { label: 'AXIMP', value: 'AXIMP', get title() { return t('struct.auto.4f5a93c037') } },
  { label: 'REFIMP', value: 'REFIMP', get title() { return t('struct.auto.48bb16c1d0') } },
  { label: 'REFMGR', value: 'REFMGR', get title() { return t('struct.auto.ac09d02628') } },
  { label: 'AXMOVE', value: 'AXMOVE', get title() { return t('struct.auto.54293ebc5a') } },
  { label: 'AXROTATE', value: 'AXROTATE', get title() { return t('struct.auto.e6dc33fedc') } },
  { label: 'AXMIRROR', value: 'AXMIRROR', get title() { return t('struct.auto.edc7f44b2a') } },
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
    get title() { return t('struct.auto.eafcf7a0b6') },
    aliases: AXIS_COMMAND_ALIASES.AX,
    group: 'struct.axis',
    order: 10,
    get description() { return t('struct.auto.0c1a96c690') },
    keywords: ['axis', 'line', '轴线', '直线'],
    meta: {
      kind: 'axis',
      curve: 'line',
      get steps() { return [t('struct.auto.7bcf27df5a'), t('struct.auto.38626092d2')] },
      get options() { return [t('struct.auto.e4fb40b855')] },
    },
  },
  {
    id: AXIS_COMMAND_IDS.polyline,
    get title() { return t('struct.auto.ff106f38c4') },
    aliases: AXIS_COMMAND_ALIASES.AXP,
    group: 'struct.axis',
    order: 20,
    get description() { return t('struct.auto.250c01b84f') },
    keywords: ['polyline', '轴线', '多段线'],
    meta: {
      kind: 'axis',
      curve: 'polyline',
      get steps() { return [t('struct.auto.7bcf27df5a'), t('struct.auto.1b9783cfd8'), t('struct.auto.8aafe92927')] },
      get options() { return [t('struct.auto.4dbce602db'), t('struct.auto.3338854d50')] },
    },
  },
  {
    id: AXIS_COMMAND_IDS.arc,
    get title() { return t('struct.auto.e26f9cc7b6') },
    aliases: AXIS_COMMAND_ALIASES.AXA,
    group: 'struct.axis',
    order: 30,
    get description() { return t('struct.auto.c602ff79b4') },
    keywords: ['arc', '3p', '三点弧', '轴线', '圆弧'],
    meta: {
      kind: 'axis',
      curve: 'arc',
      get steps() { return [t('struct.auto.588f96f406'), t('struct.auto.9f729504c9'), t('struct.auto.b2fd233fb6'), t('struct.auto.01e26a8671')] },
      get options() { return [t('struct.auto.61cf43dea5'), t('struct.auto.e4fb40b855')] },
      variants: [
        { id: 'center-radius', get label() { return t('struct.auto.5a74f28320') }, get steps() { return [t('struct.auto.588f96f406'), t('struct.auto.9f729504c9'), t('struct.auto.b2fd233fb6'), t('struct.auto.01e26a8671')] } },
        { id: 'three-point', get label() { return t('struct.auto.b1c18be031') }, keys: ['3p', '三点弧'], get steps() { return [t('struct.auto.7bcf27df5a'), t('struct.auto.1a0d270974'), t('struct.auto.38626092d2')] } },
      ],
    },
  },
  {
    id: AXIS_COMMAND_IDS.delete,
    get title() { return t('struct.auto.cb0bc09391') },
    aliases: AXIS_COMMAND_ALIASES.AXD,
    group: 'struct.axis',
    order: 40,
    get description() { return t('struct.auto.e003c1f12a') },
    keywords: ['delete', '轴线', '删除'],
    meta: {
      kind: 'axis',
      curve: null,
      get steps() { return [t('struct.auto.408b764017'), t('struct.auto.6ae3a39d9b')] },
      get options() { return [t('struct.auto.989d2d557f')] },
    },
  },
  {
    id: AXIS_COMMAND_IDS.list,
    get title() { return t('struct.auto.030fcfd010') },
    aliases: AXIS_COMMAND_ALIASES.AXLS,
    group: 'struct.axis',
    order: 50,
    get description() { return t('struct.auto.5f6653c036') },
    keywords: ['list', '轴线', '列表'],
    meta: {
      kind: 'axis',
      curve: null,
      get steps() { return [t('struct.auto.030fcfd010')] },
      options: [],
    },
  },
  {
    id: AXES_IMPORT_COMMAND_ID,
    get title() { return t('struct.auto.43fcba14da') },
    aliases: AXES_IMPORT_ALIASES,
    group: 'struct.axis',
    order: 60,
    get description() { return t('struct.auto.c42d39a6be') },
    keywords: ['import', 'dxf', 'dwg', '轴线', '导入', '轴网'],
    meta: {
      // 不是绘制命令：`kind` 与轴线的 `curve` 区分开，帮助里能看出"打开窗口"。
      kind: 'axes-import',
      curve: null,
      get steps() { return [t('struct.auto.d772f4d278'), t('struct.auto.cdffb280ea'), t('struct.auto.f1f28bb22a')] },
      options: [],
    },
  },
  {
    id: AXIS_TRANSFORM_COMMAND_IDS.move,
    get title() { return t('struct.auto.f50c0739bb') },
    aliases: AXIS_TRANSFORM_ALIASES.AXMOVE,
    group: 'struct.axis',
    order: 70,
    get description() { return t('struct.auto.79116dc69e') },
    keywords: ['move', 'translate', '轴线', '移动', '平移'],
    meta: {
      kind: 'axes-transform',
      transform: 'move',
      curve: null,
      get steps() { return [t('struct.auto.3802c36c3b'), t('struct.auto.4a9ba7d943'), t('struct.auto.da93ba768e')] },
      get options() { return [t('struct.auto.3338854d50')] },
      requiresSelection: true,
    },
  },
  {
    id: AXIS_TRANSFORM_COMMAND_IDS.rotate,
    get title() { return t('struct.auto.50adaeeeb8') },
    aliases: AXIS_TRANSFORM_ALIASES.AXROTATE,
    group: 'struct.axis',
    order: 80,
    get description() { return t('struct.auto.af38ce4cc3') },
    keywords: ['rotate', '轴线', '旋转'],
    meta: {
      kind: 'axes-transform',
      transform: 'rotate',
      curve: null,
      get steps() { return [t('struct.auto.3802c36c3b'), t('struct.auto.4a9ba7d943'), t('struct.auto.c12bda065a')] },
      get options() { return [t('struct.auto.3338854d50')] },
      requiresSelection: true,
    },
  },
  {
    id: AXIS_TRANSFORM_COMMAND_IDS.mirror,
    get title() { return t('struct.auto.83b7d0f961') },
    aliases: AXIS_TRANSFORM_ALIASES.AXMIRROR,
    group: 'struct.axis',
    order: 90,
    get description() { return t('struct.auto.b10a16c85d') },
    keywords: ['mirror', '轴线', '镜像'],
    meta: {
      kind: 'axes-transform',
      transform: 'mirror',
      curve: null,
      get steps() { return [t('struct.auto.3802c36c3b'), t('struct.auto.d3e78c17f4'), t('struct.auto.a2a7aafbf0')] },
      get options() { return [t('struct.auto.3338854d50')] },
      requiresSelection: true,
    },
  },
  {
    id: REFERENCE_IMPORT_COMMAND_ID,
    get title() { return t('struct.auto.1a47ed7a57') },
    aliases: REFERENCE_IMPORT_ALIASES,
    group: 'struct.reference',
    order: 100,
    get description() { return t('struct.auto.656a5b4f17') },
    keywords: ['reference', 'ref', 'dxf', 'dwg', '参照', '导入'],
    meta: {
      kind: 'reference-import',
      get steps() { return [t('struct.auto.94dd9b5eaf')] },
      options: [],
    },
  },
  {
    id: REFERENCE_MANAGER_COMMAND_ID,
    get title() { return t('struct.auto.aaeb13f6df') },
    aliases: REFERENCE_MANAGER_ALIASES,
    group: 'struct.reference',
    order: 110,
    get description() { return t('struct.auto.9a336b2c73') },
    keywords: ['reference', 'ref', 'manage', '参照', '管理'],
    meta: {
      kind: 'reference-manager',
      get steps() { return [t('struct.auto.d2f626363c')] },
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
        ? t('struct.auto.0b5cf944dc', { p0: keymapText })
        : t('struct.auto.0d01acb878'),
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
        label: t('struct.auto.6a18de057c'),
        action: 'finish',
        className: 'bio-cmd-dock-chip',
        onClick: () => {
          void execute({ text: '' })
        },
      },
      {
        label: t('struct.auto.d1374e017e'),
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
    const text = typeof message === 'string' && message.trim() !== '' ? message.trim() : t('struct.auto.128ff03b30')
    announce(text, 'error')
    return { ok: false, message: text }
  }

  /* ─────────────────────── HTTP（可注入；默认走同源 API） ─────────────────────── */

  async function requestJson(url, init = {}, impl = fetchImpl) {
    if (impl === null) {
      return { ok: false, status: 0, json: null, text: t('struct.auto.981d1556a3') }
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
    if (impl === null) return { ok: false, message: t('struct.auto.981d1556a3') }
    const result = await requestJson(
      '/api/struct/axes',
      { method: 'POST', body: JSON.stringify({ axes: [{ curve }] }) },
      impl,
    )
    if (!result.ok || result.json?.ok !== true) {
      return { ok: false, message: errorTextOf(result, t('struct.auto.79b86eb4e1')) }
    }
    const id = Array.isArray(result.json.createdIds) ? result.json.createdIds[0] : undefined
    return { ok: true, id: Number.isInteger(id) ? id : undefined, curve }
  }

  async function getAxes(fetchImplOverride = null) {
    const impl = fetchImplOverride ?? fetchImpl
    if (impl === null) return { ok: false, message: t('struct.auto.981d1556a3') }
    const result = await requestJson('/api/struct/axes', { method: 'GET' }, impl)
    if (!result.ok || result.json?.ok !== true) {
      return { ok: false, message: errorTextOf(result, t('struct.auto.3e46ef8215')) }
    }
    return {
      ok: true,
      axes: Array.isArray(result.json.axes) ? result.json.axes : [],
      nextAxisId: Number.isInteger(result.json.nextAxisId) ? result.json.nextAxisId : undefined,
    }
  }

  async function removeAxis(id, fetchImplOverride = null) {
    const impl = fetchImplOverride ?? fetchImpl
    if (!Number.isInteger(id) || id <= 0) return { ok: false, message: t('struct.auto.acc2aba207') }
    if (impl === null) return { ok: false, message: t('struct.auto.981d1556a3') }
    const result = await requestJson(`/api/struct/axes/${id}`, { method: 'DELETE' }, impl)
    if (!result.ok || result.json?.ok !== true) {
      return { ok: false, message: errorTextOf(result, t('struct.auto.137d3e1375', { p0: id })) }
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
    if (list.length === 0) return { ok: false, message: t('struct.auto.78ed8c3f3b') }
    if (impl === null) return { ok: false, message: t('struct.auto.981d1556a3') }
    const result = await requestJson(
      '/api/struct/axes',
      { method: 'DELETE', body: JSON.stringify({ ids: list }) },
      impl,
    )
    if (!result.ok || result.json?.ok !== true) {
      return { ok: false, message: errorTextOf(result, t('struct.auto.330a33ccee', { p0: list.length })) }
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
    if (list.length === 0) return { ok: false, message: t('struct.auto.f7e7026096') }
    if (impl === null) return { ok: false, message: t('struct.auto.981d1556a3') }
    const result = await requestJson(
      '/api/struct/axes',
      { method: 'PATCH', body: JSON.stringify({ updates: list }) },
      impl,
    )
    if (!result.ok || result.json?.ok !== true) {
      return { ok: false, message: errorTextOf(result, t('struct.auto.58300410f1', { p0: list.length })) }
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
      notify(t('struct.auto.82b4d536cb', { p0: error instanceof Error ? error.message : String(error) }), 'warn')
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
        announce(t('struct.auto.06862422d7', { p0: id }))
      } else {
        announce(
          result !== null && typeof result.message === 'string' && result.message !== ''
            ? result.message
            : t('struct.auto.79b86eb4e1'),
          'error',
        )
      }
      return result
    },
    onCancel: () => {
      settleDraw({ ok: true, cancelled: true })
      announce(t('struct.auto.6d66ed0afd'))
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
      return fail(t('struct.auto.ed774904a9'))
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
      return fail(t('struct.auto.c7a407bcb9', { p0: error instanceof Error ? error.message : String(error) }))
    }
    if (started === null || typeof started !== 'object' || started.started !== true) {
      activeDraw = null
      return fail(
        started !== null && typeof started.message === 'string'
          ? started.message
          : t('struct.auto.f5076563b7'),
      )
    }
    lastCommandId = commandId
    append('info', t('struct.auto.3f4333d335', { p0: commandId, p1: String(started.message ?? '') }))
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
    if (target === null) return fail(t('struct.auto.8fd0ce248e'))
    const raw = typeof text === 'string' ? text : ''
    const trimmed = raw.trim()
    const state = axisState()
    if (state === null) return fail(t('struct.auto.e3a661c076'))

    if (trimmed === '') {
      return applyAxisEvent(target.axisDrawFinish?.(), t('struct.auto.6a18de057c'))
    }
    const keyword = parseAxisKeyword(trimmed)
    if (keyword === 'cancel') {
      target.axisDrawCancel?.()
      return { ok: true, executed: true, message: t('struct.auto.6d66ed0afd') }
    }
    if (keyword === 'undo') {
      return applyAxisEvent(target.axisDrawUndoPoint?.(), t('struct.auto.3338854d50'))
    }
    if (keyword === 'close') {
      if (state.mode !== 'axis-polyline') {
        return fail(t('struct.auto.bd54196c65'))
      }
      return applyAxisEvent(target.axisDrawClose?.(), t('struct.auto.4dbce602db'))
    }
    if (keyword === 'finish') {
      return applyAxisEvent(target.axisDrawFinish?.(), t('struct.auto.6a18de057c'))
    }
    if (keyword === 'all') {
      return fail(t('struct.auto.d0453344bb'))
    }
    if (keyword === 'three-point') {
      if (state.mode !== 'axis-arc') {
        return fail(t('struct.auto.b06205f11f'))
      }
      if (typeof target.axisDrawSetVariant !== 'function') {
        return fail(t('struct.auto.44357a19b5'))
      }
      const switched = target.axisDrawSetVariant('three-point')
      if (switched !== null && typeof switched === 'object' && switched.ok === false) {
        return fail(switched.message ?? t('struct.auto.9c35768e1e'))
      }
      announce(t('struct.auto.cf9bf94173'))
      return { ok: true, executed: true, data: { variant: 'three-point' } }
    }

    const parsed = parseAxisAlignment(trimmed, inputContext())
    if (parsed.ok !== true) return fail(parsed.reason)
    if (typeof target.axisDrawAddPoint !== 'function') {
      return fail(t('struct.auto.1e12eeabca'))
    }
    return applyAxisEvent(target.axisDrawAddPoint(parsed.point), t('struct.auto.f837204b97'))
  }

  function applyAxisEvent(result, label) {
    if (result === null || typeof result !== 'object') {
      return { ok: true, executed: true }
    }
    if (result.ok === false) {
      return fail(result.message ?? t('struct.auto.f33edabc3c', { p0: label }))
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
        t('struct.auto.f35d12dcf8'),
      )
    }
    let dialog = null
    try {
      dialog = openImportDialog()
    } catch (error) {
      return fail(
        t('struct.auto.17ce941862', { p0: error instanceof Error ? error.message : String(error) }),
      )
    }
    if (dialog === null || dialog === undefined) {
      return fail(t('struct.auto.4595545507'))
    }
    lastCommandId = AXES_IMPORT_COMMAND_ID
    append('info', t('struct.auto.ed545e45c1'))
    return {
      ok: true,
      executed: true,
      output: t('struct.auto.ed545e45c1'),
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
    const label = isImport ? t('struct.auto.1a47ed7a57') : t('struct.auto.aaeb13f6df')
    const commandId = isImport ? REFERENCE_IMPORT_COMMAND_ID : REFERENCE_MANAGER_COMMAND_ID
    const opener = isImport ? openReferenceImport : openReferenceManager
    if (opener === null) {
      return fail(
        t('struct.auto.3477af891d', { p0: label }),
      )
    }
    let dialog = null
    try {
      dialog = opener()
    } catch (error) {
      return fail(t('struct.auto.83b334f3cf', { p0: label, p1: error instanceof Error ? error.message : String(error) }))
    }
    if (dialog === null || dialog === undefined) {
      return fail(t('struct.auto.bbaf58be88', { p0: label }))
    }
    lastCommandId = commandId
    append('info', t('struct.auto.07de865011', { p0: label }))
    return {
      ok: true,
      executed: true,
      output: t('struct.auto.07de865011', { p0: label }),
      data: { commandId },
    }
  }

  /* ─────────────────────── AXD ─────────────────────── */

  function showAxdPrompt() {
    if (pendingAxd === null) return
    const count = pendingAxd.ids.length
    const message =
      count > 0
        ? t('struct.auto.d02d8e82d0', { p0: count })
        : t('struct.auto.c4213174b4')
    const prompt = promptOf()
    lastPromptText = message
    try {
      prompt?.command?.(message, {
        options: [
          {
            label: t('struct.auto.6ae3a39d9b'),
            onSelect: () => {
              void confirmAxd()
            },
          },
          {
            label: t('struct.auto.989d2d557f'),
            onSelect: () => {
              void deleteAllAxes()
            },
          },
          { label: t('struct.auto.d1374e017e'), onSelect: cancelAxd },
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
    append('result', t('struct.auto.6d568d0e23'))
    return { ok: true, message: t('struct.auto.6d568d0e23') }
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
    if (list.length === 0) return fail(t('struct.auto.8e296ae555'))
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
            ? t('struct.auto.137d3e1375', { p0: unique[0] })
            : t('struct.auto.a8e946c10b', { p0: unique.length })
      return fail(message)
    }
    pendingAxd = null
    await refreshAfterWrite()
    idlePrompt()
    const message =
      unique.length === 1 ? t('struct.auto.1c87d36e2f', { p0: unique[0] }) : t('struct.auto.eefee863dc', { p0: unique.length })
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
          : t('struct.auto.3e46ef8215'),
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
    if (trimmed === t('struct.auto.d70f8b4b5c') || trimmed === t('struct.auto.6ae3a39d9b') || trimmed === 'yes' || trimmed === 'y') {
      return confirmAxd()
    }
    return fail(t('struct.auto.5aca247336'))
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
          ? t('struct.auto.a0a7d30509', { p0: count })
          : t('struct.auto.78d9a181a5')
    } else if (commandId === AXIS_TRANSFORM_COMMAND_IDS.mirror) {
      message =
        points.length === 0
          ? t('struct.auto.f948c00809', { p0: count })
          : t('struct.auto.aa2ab37aa9')
    } else {
      message =
        points.length === 0
          ? t('struct.auto.92b7d39755', { p0: count })
          : t('struct.auto.6232081e79')
    }
    const prompt = promptOf()
    lastPromptText = message
    const options = []
    if (points.length > 0) {
      options.push({
        label: t('struct.auto.3338854d50'),
        onSelect: () => {
          undoTransformPoint()
        },
      })
    }
    options.push({ label: t('struct.auto.d1374e017e'), onSelect: cancelTransform })
    try {
      prompt?.command?.(message, {
        hint: t('struct.auto.bbbec95122'),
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
    append('result', t('struct.auto.f4119ce8b9'))
    return { ok: true, message: t('struct.auto.f4119ce8b9') }
  }

  function undoTransformPoint() {
    if (pendingTransform === null) return { ok: false, message: t('struct.auto.ea08285ddb') }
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
      return fail(t('struct.auto.14ba19593f', { p0: label }))
    }
    const listed = await listAxes()
    if (listed === null || listed.ok !== true) {
      return fail(
        listed !== null && typeof listed.message === 'string' && listed.message !== ''
          ? listed.message
          : t('struct.auto.3e46ef8215'),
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
        t('struct.auto.33c6211a56', { p0: missing.map((id) => `#${id}`).join('、'), p1: label }),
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
    if (session === null) return fail(t('struct.auto.ea08285ddb'))
    const updates = []
    const names = []
    for (const id of session.ids) {
      const axis = session.axes.get(id)
      if (axis === undefined) {
        return fail(t('struct.auto.f27d9bec90', { p0: id }))
      }
      const transformed = resultOf(axis.curve)
      if (transformed.error !== undefined) {
        return fail(t('struct.auto.fd256af352', { p0: id, p1: transformed.error }))
      }
      updates.push({ id, patch: { curve: transformed.curve } })
      names.push(id)
    }
    const written = await patchAxes(updates)
    if (written === null || written.ok !== true) {
      return fail(
        written !== null && typeof written.message === 'string' && written.message !== ''
          ? written.message
          : t('struct.auto.58cd9af34c'),
      )
    }
    pendingTransform = null
    await refreshAfterWrite()
    idlePrompt()
    const verb =
      session.kind === 'rotate' ? t('struct.auto.f9c33b9d4d') : session.kind === 'mirror' ? t('struct.auto.6be2860b96') : t('struct.auto.dc147faa56')
    const message = t('struct.auto.ce26e456ba', { p0: verb, p1: names.length })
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
    if (session === null) return fail(t('struct.auto.ea08285ddb'))
    const trimmed = typeof text === 'string' ? text.trim() : ''
    if (trimmed === '') {
      return fail(
        session.points.length === 0
          ? t('struct.auto.5e5e1e97e4')
          : session.commandId === AXIS_TRANSFORM_COMMAND_IDS.rotate
            ? t('struct.auto.eeecc5ec74')
            : t('struct.auto.65836bc7db'),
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
      if (!Number.isFinite(degrees)) return fail(t('struct.auto.901c061977'))
      const pivot = session.points[0]
      const angleRad = (degrees * Math.PI) / 180
      if (isZeroRotation(angleRad)) {
        return fail(t('struct.auto.dce457cf1e'))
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
        return fail(t('struct.auto.9d0ebd7207'))
      }
      return applyTransform((curve) => translateCurve(curve, delta))
    }
    if (session.commandId === AXIS_TRANSFORM_COMMAND_IDS.rotate) {
      if (axisDistance(base, second) <= 1e-9) {
        return fail(t('struct.auto.6dbfb940a8'))
      }
      const angleRad = Math.atan2(second[1] - base[1], second[0] - base[0])
      if (isZeroRotation(angleRad)) {
        return fail(t('struct.auto.6093e1f1aa'))
      }
      return applyTransform((curve) => rotateCurve(curve, base, angleRad), { angleRad })
    }
    // AXMIRROR
    if (axisDistance(base, second) <= 1e-9) {
      return fail(t('struct.auto.54a7ad9fed'))
    }
    return applyTransform((curve) => mirrorCurve(curve, base, second))
  }

  /* ─────────────────────── AXLS / 帮助 ─────────────────────── */

  function formatAxisLine(axis) {
    const id = axis !== null && typeof axis === 'object' && Number.isInteger(axis.id) ? axis.id : '?'
    const name =
      axis !== null && typeof axis === 'object' && typeof axis.name === 'string' && axis.name.trim() !== ''
        ? axis.name.trim()
        : t('struct.auto.ece5c213e3')
    const kind =
      axis !== null && typeof axis === 'object' && axis.curve !== null && typeof axis.curve === 'object'
        ? String(axis.curve.kind ?? '?')
        : '?'
    const visible = axis !== null && typeof axis === 'object' && axis.visible === false ? t('struct.auto.acf3d6d624') : t('struct.auto.3bdf49bb6f')
    return `#${id} ${name} ${kind} ${visible}`
  }

  async function listAxisCommand() {
    const listed = await listAxes()
    if (listed === null || listed.ok !== true) {
      return fail(listed !== null && typeof listed.message === 'string' ? listed.message : t('struct.auto.3e46ef8215'))
    }
    const axes = Array.isArray(listed.axes) ? listed.axes : []
    const header = t('struct.auto.d44ec31e4f', { p0: axes.length, p1: String(listed.nextAxisId ?? '?') })
    const lines = [header, ...axes.map((axis) => formatAxisLine(axis))]
    const output = lines.join('\n')
    append('result', output)
    announce(t('struct.auto.7a3ae36f23', { p0: axes.length }))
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
          (steps === '' ? '' : t('struct.auto.7af6a89174', { p0: steps })) +
          (options === '' ? '' : t('struct.auto.164688c313', { p0: options })),
      )
    }
    if (lines.length === 0) return t('struct.auto.7e5e2ca2e3', { p0: query })
    return t('struct.auto.745c9f79de', { p0: lines.join('\n') })
  }

  function showHelp(query) {
    let output = null
    if (helpOf !== null) {
      try {
        output = helpOf(typeof query === 'string' ? query : '')
      } catch (error) {
        output = null
        notify(t('struct.auto.d1bdb19135', { p0: error instanceof Error ? error.message : String(error) }), 'warn')
      }
    }
    if (typeof output !== 'string' || output.trim() === '') output = fallbackHelp(query)
    append('info', output)
    announce(t('struct.auto.daeb1b65e8'))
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
      return fail(t('struct.auto.b2b16053a2', { p0: commandId }))
    }
    return startAxisCommand(commandId)
  }

  async function execute(request) {
    if (disposed) return fail(t('struct.auto.fe6951d717'))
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
          t('struct.auto.dbc4f9c5ab'),
        )
      }
      return startCommand(lastCommandId)
    }
    const commandId = commandIdOf(request)
    if (commandId === null) {
      return fail(t('struct.auto.b2b16053a2', { p0: text.split(/\s+/u)[0] ?? text }))
    }
    return startCommand(commandId)
  }

  function cancel() {
    if (pendingTransform !== null) return cancelTransform()
    if (pendingAxd !== null) return cancelAxd()
    if (activeDraw !== null) {
      const target = viewport()
      if (target !== null && typeof target.axisDrawCancel === 'function') target.axisDrawCancel()
      return { ok: true, message: t('struct.auto.6d66ed0afd') }
    }
    return { ok: true }
  }

  const provider = {
    id: STRUCT_COMMAND_PROVIDER_ID,
    label: t('struct.auto.7ce9707403'),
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
      const footer = t('struct.auto.41f3ad0982', { p0: keymap })
      if (query === '') {
        return format.list(entries, { footer })
      }
      const exact = format.resolve(entries, query)
      if (exact !== null) {
        return `${format.detail(exact)}\n\n${footer}`
      }
      const matches = format.search(entries, query)
      if (!Array.isArray(matches) || matches.length === 0) {
        return t('struct.auto.7e5e2ca2e3', { p0: query })
      }
      return format.list(matches, { groups: false, footer })
    },

    dock: {
      tab: {
        id: STRUCT_COMMAND_DOCK_TAB_ID,
        key: STRUCT_COMMAND_DOCK_TAB_KEY,
        title: t('struct.auto.eb0cb942f4'),
        icon: '>',
        // AI 助手为 order 5，结果/问题/消息为 30/40/50；10 让「命令」排在 AI 之后第 2 位。
        order: 10,
        focusOnTyping: true,
      },
      layout: 'split',
      ariaLabel: t('struct.auto.38927df401'),
      label: '>',
      hint: '',
      placeholder: t('struct.auto.7b3b6a97e0'),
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
      sidePanel: { title: t('struct.auto.6c6e0020e0') },
      chips: [
        { label: t('struct.auto.6a18de057c'), action: 'finish', className: 'bio-cmd-dock-chip' },
        { label: t('struct.auto.d1374e017e'), action: 'cancel', className: 'bio-cmd-dock-chip' },
      ],
      subscribe(nextSink) {
        sink = nextSink
        try {
          nextSink?.append?.(
            'hint',
            t('struct.auto.14c5675e8c'),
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
