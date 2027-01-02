/*
 * 见下方正文：保留原文件头注释的语义，P314 扩展为多页签映射。
 */
/**
 * CAD 命令 → **平台外壳功能区**的映射（P314 多页签版）。
 *
 * 为什么不再由视口自己画 ribbon：外壳顶部已经有一条整宽功能区（`bio-ui` 的
 * `createRibbon`），CAD 面板里再画一条 AutoCAD 风格 ribbon，用户就会同时看到
 * 两套功能区——这是 P90 要修的缺陷。现在：
 *
 *  - CAD 通过 `api.registerRibbonTab` 增加三个页签：**开始**（`cad.start`）、
 *    **布局**（`cad.layout`）、**注释**（`cad.annotate`）；文件页是平台的，
 *    CAD 只往里加「图纸 / 外部参照」两组按钮；
 *  - 每个按钮通过 `api.registerRibbonCommand` 注册，`run` 调
 *    `window.__draftViewportApi.executeCommand(原命令 id)`；
 *  - `checked` / `enabled` 读视口的 `commandState()` 快照，视口每次状态变化
 *    派发 `bio:draft-state-change`，插件收到后调 `api.refreshRibbon()`。
 *
 * 这个文件只做**映射**，不碰编辑器、不碰 DOM：命令仍由 `commands.js` 的
 * 注册表执行，绘图逻辑一行没变。
 */
import { t } from '@building-in-one/bio-i18n'

import { COMMANDS, buildRibbonTabs } from './commands.js'
import { iconOf } from './icons.js'
// 词条在模块加载时注册（CAD 页签/禁用原因的文案，见 messages.js）。
import './messages.js'

/** 开始页签 id（与平台的 file/model/... 不冲突）。 */
export const CAD_RIBBON_TAB_ID = 'cad.start'
/** 页签标题是函数：切语言后外壳 `refresh()` 会重新求值。 */
export const CAD_RIBBON_TAB_TITLE = () => t('cad.ribbon.tab.start')
/**
 * 平台页签里「文件」永远排第一（`bio-ui` 的硬规则），所以 CAD 的「开始」
 * 排在文件之后、其它平台页签（默认 order 100）之前。
 */
export const CAD_RIBBON_TAB_ORDER = 10

/** 命令注册表的页签 id → 外壳页签 id（`file` 是平台页签）。 */
export const SHELL_TAB_OF = Object.freeze({
  home: CAD_RIBBON_TAB_ID,
  manage: 'cad.manage',
  layout: 'cad.layout',
  annotate: 'cad.annotate',
  file: 'file',
})

/**
 * CAD 自有的页签（文件页由平台注册，这里不重复注册）。
 *
 * order 取"页签之间的空隙"：开始 10（紧随文件）→ 布局 18 → 注释 19，
 * 都排在平台默认 100 之前。
 */
export const CAD_RIBBON_TABS = [
  { id: CAD_RIBBON_TAB_ID, title: CAD_RIBBON_TAB_TITLE, order: CAD_RIBBON_TAB_ORDER },
  { id: 'cad.manage', title: () => t('cad.ribbon.tab.manage'), order: 15 },
  { id: 'cad.layout', title: () => t('cad.ribbon.tab.layout'), order: 18 },
  { id: 'cad.annotate', title: () => t('cad.ribbon.tab.annotate'), order: 19 },
]

/** 平台要求命令 id 形如 `<plugin-id>.<name>`：`tool:line` → `cad.tool.line`。 */
export function shellCommandId(commandId) {
  return `cad.${commandId.replace(':', '.')}`
}

/**
 * 当前 profile 是否该注册 CAD 页签。
 *
 * struct profile 的主面板是结构工作台；CAD 视口只是可选面板，不该把 AutoCAD
 * 页签塞进结构功能区（会让结构专业看到一套不属于当前工作的按钮）。cad-only
 * 以及认识不到的 profile 都按"CAD 是主工作区"处理。
 *
 * @param {{ capabilities?: { struct?: boolean } } | null | undefined} profile
 * @returns {boolean}
 */
export function cadRibbonAllowed(profile) {
  return profile?.capabilities?.struct !== true
}

/** 需要至少选中一个图元才能执行的命令（M2 变换类已支持 Verb-Noun，无需预选）。 */
const SELECTION_REQUIRED = new Set([
  'cmd:delete',
  'cmd:explode',
  'cmd:array',
  'cmd:batchTrim',
  'cmd:batchExtend',
  'cmd:clipboardCopy',
  'cmd:clipboardCut',
  'cmd:matchProperties',
  'cmd:layerAssign',
  'cmd:groupCreate',
])

/** 只能在模型空间执行的绘图/编辑命令（布局空间只读模型几何）。 */
const MODEL_SPACE_ONLY = new Set([
  'tool:point',
  'tool:line',
  'tool:circle',
  'tool:arc',
  'tool:rectangle',
  'tool:polyline',
  'tool:blockInsert',
  'tool:break',
  'tool:trim',
  'tool:extend',
  'tool:fillet',
  'tool:chamfer',
  'tool:move',
  'tool:copy',
  'tool:mirror',
  'tool:rotate',
  'tool:scale',
  'tool:arrayPolar',
  'tool:divide',
  'tool:measure',
  'tool:offset',
  'tool:dimLinear',
  'tool:dimAligned',
  'tool:dimRadius',
  'tool:dimDiameter',
  'tool:dimAngular',
  'tool:text',
  'tool:leader',
  'cmd:delete',
  'cmd:explode',
  'cmd:undo',
  'cmd:redo',
  'cmd:array',
  'cmd:breakIntersections',
  'cmd:batchTrim',
  'cmd:batchExtend',
  'cmd:clipboardPaste',
  'cmd:groupCreate',
  // 块编辑只改模型空间；布局里插入也看不见，先切回模型。
  'cmd:blockEdit',
])

/** 只能在布局空间执行的视口命令。 */
const LAYOUT_SPACE_ONLY = new Set([
  'cmd:viewportNew',
  'cmd:viewportDelete',
  'cmd:viewportScale',
  'cmd:viewportFit',
  'cmd:layoutRename',
  'cmd:layoutDelete',
  'cmd:layoutExport',
])

/** 需要先选中一个视口才能执行的命令。 */
const VIEWPORT_SELECTION_REQUIRED = new Set([
  'cmd:viewportDelete',
  'cmd:viewportScale',
  'cmd:viewportFit',
])

const viewportNotReady = () => t('cad.ribbon.viewport-not-ready')
const needSelection = () => t('cad.ribbon.need-selection')

/**
 * 一条命令当前是否勾选。
 *
 * 开关命令直接复用注册表里的 `get(ctx)`（ctx 是视口状态快照，字段名与
 * `commandContext()` 一致）；工具类命令（`tool:*`）的"勾选"表示当前工具。
 */
function isChecked(commandId, state) {
  if (state === null) return false
  const entry = COMMANDS[commandId]
  if (entry?.kind === 'toggle') {
    try {
      return entry.get(state) === true
    } catch {
      return false
    }
  }
  if (commandId.startsWith('tool:')) return state.tool === commandId.slice('tool:'.length)
  return false
}

/**
 * 不可用原因；`null` = 可用。
 *
 * 视口未挂载时**所有按钮都禁用**（但照常显示），tooltip 说明"图纸视口尚未
 * 就绪"；后端能力不足（块）或当前空间不支持该命令时同样给出可操作原因。
 */
function disabledReasonOf(commandId, state) {
  const entry = COMMANDS[commandId]
  if (typeof entry?.unavailable === 'string') return entry.unavailable
  if (state === null || state.ready !== true) return viewportNotReady()
  if (commandId === 'cmd:undo' && state.canUndo !== true) return t('cad.ribbon.undo.empty')
  if (commandId === 'cmd:redo' && state.canRedo !== true) return t('cad.ribbon.redo.empty')
  if (commandId === 'cmd:blockCreate' && !(state.selected > 0)) return needSelection()
  if (commandId === 'cmd:blockInsert' && !(state.blockCount > 0)) {
    return t("cad.commands.there-is-no-block-definition-yet-first-select-th")
  }
  if (commandId === 'cmd:blockEdit' && state.editingBlock) {
    return t("cad.viewport.editing-block-p0-only-supports-editing-one-layer", { p0: String(state.editingBlock) })
  }
  if (commandId === 'cmd:blockEdit' && !(state.selectedBlocks > 0)) {
    return t("cad.viewport.please-select-a-block-to-insert-first-or-click-e")
  }
  if (
    (commandId === 'cmd:blockEditSave' || commandId === 'cmd:blockEditCancel') &&
    !state.blockEditActive
  ) {
    return t("cad.viewport.there-are-currently-no-blocks-being-edited")
  }
  if (
    commandId === 'cmd:explode' &&
    !(state.selectedPolylines > 0) &&
    !(state.selectedBlocks > 0)
  ) {
    return t('cad.ribbon.explode.need-polyline')
  }
  if (commandId === 'cmd:clipboardPaste' && state.clipboard !== true) return t("cad.ribbon.clipboard-is-empty-copy-the-entity-first")
  if (commandId === 'cmd:fileSave' && state.fileName === null) {
    return t("cad.ribbon.the-current-drawing-does-not-have-a-file-path-pl")
  }
  if (MODEL_SPACE_ONLY.has(commandId) && state.space === 'layout') {
    return t("cad.ribbon.the-layout-space-only-reads-the-model-geometry-p")
  }
  if (LAYOUT_SPACE_ONLY.has(commandId) && state.space === 'model') {
    return t("cad.ribbon.please-switch-to-the-layout-space-status-bar-or")
  }
  if (VIEWPORT_SELECTION_REQUIRED.has(commandId) && state.selectedViewport === null) {
    return t("cad.ribbon.please-select-a-viewport-in-the-layout-first-cli")
  }
  if (SELECTION_REQUIRED.has(commandId) && !(state.selected > 0)) return needSelection()
  return null
}

/**
 * 由 CAD 命令注册表派生外壳功能区命令。
 *
 * @param {object} options
 * @param {() => object | null} options.viewportOf 取当前视口（换工作区会重挂）。
 * @param {(message: string) => void} options.notify 视口未就绪等可读错误的出口。
 * @returns {readonly object[]} 可直接交给 `api.registerRibbonCommand` 的命令。
 */
export function createCadRibbonCommands({ viewportOf, notify }) {
  if (typeof viewportOf !== 'function') {
    throw new Error(t('cad.ribbon.error.viewport-of'))
  }
  if (typeof notify !== 'function') {
    throw new Error(t('cad.ribbon.error.notify'))
  }

  /** 视口状态快照；视口不在（面板未挂载/已卸载）时为 null。 */
  const readState = () => {
    const viewport = viewportOf()
    return viewport !== null && typeof viewport.commandState === 'function'
      ? viewport.commandState()
      : null
  }

  /** 统一执行入口：按钮点击最终都落到这里（与工具桥同一套命令注册表）。 */
  const runCommand = (commandId) => {
    const viewport = viewportOf()
    if (viewport === null || typeof viewport.executeCommand !== 'function') {
      notify(viewportNotReady())
      return false
    }
    return viewport.executeCommand(commandId) === true
  }

  const commands = []
  for (const tab of buildRibbonTabs()) {
    const shellTab = SHELL_TAB_OF[tab.id]
    if (shellTab === undefined) continue
    // 文件页与平台共用：CAD 的组排在宿主「新建」(5) 之后、「系统」(90) 之前。
    const baseOf = (groupIndex) =>
      tab.id === 'file' ? 10 + groupIndex * 30 : groupIndex * 100
    tab.groups.forEach((group, groupIndex) => {
      group.buttons.forEach((button, index) => {
        const commandId = button.id
        const entry = COMMANDS[commandId]
        if (entry === undefined) return
        // 勾选槽：开关命令 + 工具命令（当前工具）。工具本身仍是大按钮，
        // 只有开关类收成小按钮（AutoCAD 的开关条更紧凑）。
        const hasCheck = entry.kind === 'toggle' || commandId.startsWith('tool:')
        commands.push({
          id: shellCommandId(commandId),
          title: () => entry.label,
          tab: shellTab,
          group: group.id,
          groupLabel: () => group.label,
          order: baseOf(groupIndex) + index,
          // AutoCAD 习惯：动作/工具是大按钮（图标在上），开关类是小按钮。
          // 文件页只允许命令显式声明 small（平台「新建」保持大按钮）；
          // 其余 CAD 页签一律小按钮。
          size: entry.size === 'small' ? 'small' : (shellTab === 'file' ? 'large' : 'small'),
          icon: iconOf(entry.icon ?? commandId),
          ...(entry.hint !== undefined ? { hint: entry.hint } : {}),
          ...(hasCheck ? { checked: () => isChecked(commandId, readState()) } : {}),
          enabled: () => disabledReasonOf(commandId, readState()) === null,
          disabledReason: () => disabledReasonOf(commandId, readState()) ?? '',
          run: () => {
            runCommand(commandId)
          },
        })
      })
    })
  }
  return commands
}
