/**
 * 图纸视口面板（主屏槽位）。
 *
 * **只有 Canvas 2D 绘图区**（平移/缩放/捕捉/绘制）。命令按钮在平台外壳的
 * 功能区里（见 `ribbon-commands.js`）：本面板不再画第二条 ribbon，但仍然是
 * 命令的执行者与状态源——
 *
 *  - `executeCommand(id)` 是外壳按钮的统一入口（与快捷键/右键菜单同一路径）；
 *  - `commandState()` 给外壳提供 enabled/checked 快照；
 *  - 每次状态变化派发 `bio:draft-state-change`，插件据此刷新外壳功能区。
 *
 * 绘图工具与捕捉是**纯逻辑模块**（`tools.js` / `snap.js`），
 * 这里只负责把点击喂进去、把结果画出来。
 */
import { CommandStack, defineCommand } from '@building-in-one/bio-core'

import { blockRows as buildBlockRows, isAnonymousBlock } from './block-manager.js'
import { COMMANDS, needsPointSession, noChange, ok, resultText } from './commands.js'
import {
  buildAngularDimension,
  buildDiameterDimension,
  buildLeader,
  buildLinearDimension,
  buildRadiusDimension,
  buildText,
} from './annotate.js'
import { expandInsert, entitiesRelativeTo, findBlock } from './blocks.js'
import { pointFromDistanceDirection, resolveCommandInput } from './command-line.js'
import { CAD_COMMAND_PROVIDER_ID } from './command-provider.js'
import {
  GUIDED_MODIFY_TOOLS,
  buildPromptChips,
  createModifySession,
} from './command-session.js'
import { contextMenuItems, createContextMenu } from './context-menu.js'
import { draftFileFormat, draftLoadNotice, formatCount } from './draft-file.js'
import {
  COMMAND_INPUT_EVENT,
  DYNAMIC_INPUT_ROLE,
  buildDynamicInputText,
  placeDynamicInput,
  readDynamicInputPreference,
  shouldShowDynamicInput,
  writeDynamicInputPreference,
} from './dynamic-input.js'
import { DraftEditor } from './editor.js'
import { distanceToSegment, entityBounds, translateEntity } from './geometry.js'
import {
  createLayout,
  createViewport as createLayoutViewport,
  DEFAULT_PAGE,
  fitViewportToBounds,
  modelToPaper,
  normalizeLayoutName,
  parseViewportScale,
  removeViewport as removeLayoutViewport,
  updateViewport as updateLayoutViewport,
  viewportAt,
  viewportScaleLabel,
} from './layouts.js'
import { CROSSHAIR_PICKBOX, drawCrosshair as paintCrosshair, drawScene } from './viewport/paint.js'
import { decodeBreak, decodeSplits, encodeEntities } from './parcel.js'
import { PARAM_DEFAULTS } from './params.js'
import { rectFromPoints, selectInRect, selectionMode } from './selection.js'
import { DEFAULT_SNAP_OPTIONS, resolvePoint } from './snap.js'
import {
  DEFAULT_TEXT_HEIGHT,
  clampStyleParam,
  copyStyleName,
  findDimStyle,
  findTextStyle,
  normalizeDimStyles,
  normalizeTextStyles,
  resolveStyleName,
  styleUsageOf,
  validateStyleName,
} from './styles.js'
import { TOOLS, createToolSession } from './tools.js'
import { t } from './i18n.js'

export const draftViewportPanel = {
  id: 'draft-viewport',
  title: t("cad.viewport.drawing"),
  slot: 'main',
  order: 20,
  icon: '▱',
  mount(container) {
    const wrapper = document.createElement('div')
    wrapper.style.cssText =
      'display:flex;flex-direction:column;width:100%;height:100%;overflow:hidden;background:#10151c'
    container.append(wrapper)

    // ── 画布区 ────────────────────────────────────────────────
    const area = document.createElement('div')
    area.style.cssText = 'position:relative;flex:1;min-height:0;overflow:hidden'
    wrapper.append(area)

    const canvas = document.createElement('canvas')
    // AutoCAD 习惯：画布隐藏系统鼠标指针，由覆盖层画十字光标 + 拾取框。
    canvas.style.cssText = 'display:block;width:100%;height:100%;cursor:none'
    area.append(canvas)
    const context = canvas.getContext('2d')

    // 十字光标覆盖层：独立画布，`pointer-events:none` 不拦截点击。
    //
    // 不画进主画布有两个硬理由：
    //  1. 导出/截图取的是主画布像素，光标不应出现在结果里；
    //  2. 光标每帧都跟随指针重绘，混进 drawScene 会让整张图纸也跟着重画。
    // 叠放顺序：在 hud/status 之前 append，提示文字仍在光标之上。
    const crosshairLayer = document.createElement('canvas')
    crosshairLayer.dataset.role = 'cad-crosshair'
    crosshairLayer.style.cssText =
      'position:absolute;left:0;top:0;width:100%;height:100%;pointer-events:none;display:none'
    area.append(crosshairLayer)
    const crosshairContext = crosshairLayer.getContext('2d')

    const hud = document.createElement('div')
    hud.style.cssText =
      'position:absolute;right:12px;top:12px;padding:5px 9px;border-radius:var(--bio-radius-md);' +
      'background:rgba(13,18,24,.82);border:1px solid #26313d;color:#7d8b9a;font-size:11px'
    area.append(hud)

    const status = document.createElement('div')
    status.style.cssText =
      'position:absolute;left:12px;bottom:12px;padding:5px 9px;border-radius:var(--bio-radius-md);' +
      'background:rgba(13,18,24,.82);border:1px solid #26313d;color:#7d8b9a;font-size:11px'
    area.append(status)

    // ADR-0068 M3：光标旁的动态输入气泡。
    //
    // 只读 DOM 叠层（不画进主画布像素，导出/截图不会带上它），
    // `pointer-events:none` 不拦截任何点击；内容与位置由 refreshDynamicInput
    // 在指针移动/命令刷新时更新，不触发整张图纸重画。
    const dynamicInput = document.createElement('div')
    dynamicInput.dataset.role = DYNAMIC_INPUT_ROLE
    dynamicInput.style.cssText =
      'position:absolute;left:0;top:0;display:none;pointer-events:none;user-select:none;' +
      'max-width:320px;padding:4px 8px;border-radius:var(--bio-radius-md);white-space:pre;' +
      'overflow:hidden;text-overflow:ellipsis;background:var(--bio-panel);' +
      'border:1px solid var(--bio-line);color:var(--bio-text);font-size:11px;line-height:1.5;z-index:3'
    dynamicInput.style.display = 'none'
    area.append(dynamicInput)

    // 2D-B：画布中央的"块未加载"提示（可点击进块管理器）。
    //
    // top-level 打开的图纸，可见几何几乎都在 INSERT 里——块定义没加载时画布
    // 会是空的。状态栏/命令栏已经说了，但用户第一眼在画布上；这里再给一条
    // 非阻塞、可点击的提示（不是对话框，不打断操作）。
    const missingNotice = document.createElement('div')
    missingNotice.dataset.role = 'cad-missing-blocks-notice'
    missingNotice.style.cssText =
      'display:none;position:absolute;left:50%;top:50%;transform:translate(-50%,-50%);' +
      'max-width:72%;padding:10px 14px;border-radius:var(--bio-radius-md);' +
      'background:var(--bio-panel);border:1px solid var(--bio-line);' +
      'color:var(--bio-text);font-size:12px;line-height:1.6;text-align:center;cursor:pointer'
    missingNotice.addEventListener('click', () => {
      globalThis.window?.__draftCadUi?.openBlockManager?.('missing')
    })
    area.append(missingNotice)

    // ── 块编辑条：隔离编辑块定义时的"保存 / 取消"入口 ─────────
    //
    // 不用平台对话框：块编辑期间画布必须继续可操作（选择/移动/绘制），
    // 模态窗口会挡住它。这里只放一条画布内的条，按钮仍走同一个视口 API，
    // 与命令栏 `cmd:blockEditSave/Cancel` 是同一条路径。
    const blockBar = document.createElement('div')
    blockBar.dataset.role = 'cad-block-edit-bar'
    blockBar.style.cssText =
      'display:none;position:absolute;left:12px;top:12px;align-items:center;gap:8px;' +
      'padding:5px 9px;border-radius:var(--bio-radius-md);' +
      'background:var(--bio-panel);border:1px solid var(--bio-accent-border);' +
      'color:var(--bio-text);font-size:12px'
    area.append(blockBar)

    // ── 布局页签条（P314）：模型 / 各布局 / 新建布局 ────────────
    const layoutStrip = document.createElement('div')
    layoutStrip.className = 'bio-tab-bar bio-cad-space-strip'
    layoutStrip.dataset.role = 'cad-space-strip'
    wrapper.append(layoutStrip)

    // ── 状态 ──────────────────────────────────────────────────
    const editor = new DraftEditor()
    const view = { scale: 1, offsetX: 0, offsetY: 0 }
    const hover = { x: 0, y: 0, worldX: 0, worldY: 0 }
    const snapOptions = { ...DEFAULT_SNAP_OPTIONS }
    /** 对象捕捉总开关（AutoCAD F3）。 */
    let snapEnabled = true
    /** 正交模式（AutoCAD F8）：从上一个点起只走水平/垂直。 */
    let orthoEnabled = false
    /** 栅格显示（AutoCAD F7）。 */
    let gridEnabled = false
    /**
     * 动态输入 HUD（ADR-0068 M3）：默认开启。
     * 普通浏览器用 localStorage 记住偏好；无环境/读写失败时静默退化。
     */
    const dynamicInputStorage = (() => {
      try {
        return globalThis.localStorage ?? null
      } catch {
        return null
      }
    })()
    let dynamicInputEnabled = readDynamicInputPreference(dynamicInputStorage)
    /** 上一个命令：空闲时 Enter / 空格重复（AutoCAD 习惯）。 */
    let lastCommand = null
    /** 中键双击（AutoCAD 的"缩放到全图"）。 */
    let lastMiddleDown = 0
    let tool = 'select'
    let session = null
    let modifySession = null
    let offsetDistance = 200
    /** 圆角/倒角需要先点一条、再点另一条；这里放第一条的 id。 */
    const pending = { id: null }
    /**
     * 场景会话：图元留在内核内存里，后续调用只传句柄。
     * `key` 是失效依据（图纸版本 + 隐藏图层）。
     */
    let scene = { handle: null, key: '' }

    /** 圆角半径 / 倒角距离 / 阵列参数：默认值集中在 params.js，宿主设置会覆盖。 */
    const params = { ...PARAM_DEFAULTS }
    let lastSnap = null
    /** 光标下的夹点（悬停高亮 + 点击开始拉伸）。 */
    let hoverGrip = null
    let drag = null
    /** 框选矩形（世界坐标）；点击-点击框选待定期间才非空。 */
    let selectionBox = null
    /**
     * 点击-点击框选的起点（AutoCAD 语义）。
     *
     * 第一次左键点空白记录 anchor，移动只更新橡皮筋；第二次左键才完成选择。
     * 非空时 `selectionBox` 就是从 anchor 到当前指针的矩形。
     */
    let boxAnchor = null
    /** 当前框选方向：true = 交叉（绿，右→左），false = 窗口（蓝，左→右）。 */
    let selectionCrossing = false
    /** 十字光标：是否在画布内 + 最近一次指针位置（CSS 像素）。 */
    let cursorInside = false
    const cursorPoint = { x: 0, y: 0 }
    let drawing = null
    /**
     * 本次打开的加载事实（DWG 截断/只读/总实体数）。
     *
     * 放在会话状态而不是 `drawing` 里：`drawing` 原样交给保存/导出与
     * `bio:draft-loaded` 事件，往里塞 UI 字段会随 `drawingPayload()` 写回文件。
     */
    let loadInfo = null
    let error = null

    /* ── P314：图层 / 布局 / 外部参照 / 剪贴板 / 编组 / 文字输入 ── */

    /** 图层表：[{name}]；隐藏集合仍在 editor.hiddenLayers（单一真相）。 */
    let layerNames = []
    /**
     * 图层颜色（显示用 Map，名字 → `#rrggbb`）。
     *
     * P325 起颜色是**文档数据**，不再是会话级显示覆盖：真源是
     * `drawing.layerColors`（打开文件时从 DXF 图层表读入，保存时写回），
     * 这个 Map 只是"按名字 O(1) 查色"的索引，绘制/图层面板都读它。
     * 没有颜色的图层仍用 `paint.js` 的默认色板。
     */
    const layerColors = new Map()
    /**
     * 标注 / 文字样式表（DXF DIMSTYLE / STYLE）。
     *
     * 与图层颜色同一口径：是**文档数据**，随打开读入、随保存写回；这里只是
     * 会话里的当前副本。缺表/坏条目由 `styles.js` 降级（Standard 恒存在）。
     */
    let dimStyles = normalizeDimStyles(null)
    let textStyles = normalizeTextStyles(null)
    /** 当前样式名：新建标注/文字用它（打开图纸时取 DXF 的当前样式）。 */
    let dimStyleCurrent = resolveStyleName(null, dimStyles)
    let textStyleCurrent = resolveStyleName(null, textStyles)
    /** 当前图层：新图元落到这里（editor.inkLayer 的同一次写入）。 */
    let currentLayer = t("cad.editor.beam")
    /** 布局页（DXF LAYOUT；随保存写出，见 layouts.js）。 */
    let layouts = []
    /** 当前空间：'model' 或布局 id。 */
    let space = 'model'
    /** 布局空间的视图变换（与模型空间的 `view` 分开保存，切换不丢缩放）。 */
    const layoutView = { scale: 1, offsetX: 0, offsetY: 0 }
    let selectedViewportId = null
    /** 布局里拖动/缩放视口的状态。 */
    let layoutDrag = null
    /** 外部参照：[{id,name,path,entities,layers,mtime,missing,visible}]。 */
    let xrefs = []
    let xrefSequence = 0
    /** 块定义（DXF BLOCKS）：[{name, basePoint, description, anonymous, entities}]。 */
    let blocks = []
    /**
     * 块编辑（在位编辑）会话；null = 正常图纸编辑。
     *
     * 进入时把 `editor.entities` 换成块定义的图元副本（隔离显示），并把撤销栈
     * 换成临时栈；退出时恢复原数组/原栈。保存再把"整块定义替换"作为**一条**
     * 命令压回原栈，因此一次 undo 能回退整次块编辑；取消则丢弃临时栈。
     */
    let blockEdit = null
    /** 图纸空间自己的图元（标题栏等；带 layout 字段，不属于模型空间）。 */
    let paperEntities = []
    /** 剪贴板：图元输入的副本（会话级）。 */
    let clipboard = []
    /** 编组：[{name, ids}]（随保存写入 DXF GROUP）。 */
    let groups = []
    let groupSequence = 0
    /**
     * 未加载的块（2D-B）：top-level / none 打开后由 INSERT 引用扫描得到。
     *
     * 每项 `{name, entityCount, insertCount, nestedCount, referenced}`；
     * 块定义不在 `blocks` 里，但插入仍然要显示「缺失」而不是伪造几何。
     */
    let missingBlocks = []
    /**
     * 编组导入报告（2D-B）：`{total, imported, empty, dangling, duplicateNames, unnamed}`。
     *
     * 组名冲突 / 悬空句柄不能静默——命令栏与编组管理器读它给可读提示。
     */
    let groupImport = null
    /** 文字/引线在等输入内容：`{anchor, tool}`。 */
    let pendingText = null
    /** 当前文件（真实路径，由打开/另存为给出；没有路径时「保存」会提示先另存为）。 */
    let currentFile = null
    /**
     * 上次保存 / 打开时的撤销栈深度（2D 的「● 未保存」基线）。
     *
     * 为什么用栈深度而不是图元哈希：`editor.version` 也会因隐藏/选择等**视图
     * 状态**递增，拿它当 dirty 会误报；命令栈只在真正可撤销的编辑后增长，
     * 撤销回保存点后深度又回到基线，正好表示"内容与保存时一致"。
     */
    let savedStackSize = 0
    /** 命令栏最近一次提示（供 dock 首屏补齐）。 */
    let promptState = { text: '', active: false }
    /** 命令坞正在输入的文本（只用于动态输入回显，不参与命令解析）。 */
    let draftCommandInput = ''
    /** 上帧气泡文本缓存：指针移动时只在内容变化时写 DOM。 */
    let dynamicInputText = ''
    /** 气泡尺寸缓存：文本没变就不量 offsetWidth（避免每次鼠标移动强制同步布局）。 */
    let dynamicInputWidth = 0
    let dynamicInputHeight = 0
    const width = () => area.clientWidth || 1
    const height = () => area.clientHeight || 1

    const toScreen = (x, y) => [
      width() / 2 + x * view.scale + view.offsetX,
      height() / 2 - (y * view.scale + view.offsetY),
    ]
    const toWorld = (screenX, screenY) => {
      const px = screenX - width() / 2
      const py = screenY - height() / 2
      return [(px - view.offsetX) / view.scale, (-py - view.offsetY) / view.scale]
    }

    /** 布局页坐标 → 屏幕（纸面原点在左下角，与模型坐标同向）。 */
    const paperToScreen = (px, py) => {
      const page = activeLayout()?.page ?? DEFAULT_PAGE
      return [
        width() / 2 + (px - page.width / 2) * layoutView.scale + layoutView.offsetX,
        height() / 2 - (py - page.height / 2) * layoutView.scale + layoutView.offsetY,
      ]
    }
    /** 屏幕 → 布局页坐标。 */
    const screenToPaper = (screenX, screenY) => {
      const page = activeLayout()?.page ?? DEFAULT_PAGE
      const px = screenX - width() / 2
      const py = screenY - height() / 2
      return [
        page.width / 2 + (px - layoutView.offsetX) / layoutView.scale,
        page.height / 2 - (py - layoutView.offsetY) / layoutView.scale,
      ]
    }
    /** 当前空间下"世界/纸面坐标 → 屏幕"：命令与指针都只认这一个。 */
    const spaceToScreen = (x, y) => (space === 'model' ? toScreen(x, y) : paperToScreen(x, y))
    const screenToSpace = (screenX, screenY) =>
      space === 'model' ? toWorld(screenX, screenY) : screenToPaper(screenX, screenY)

    const activeLayout = () => (space === 'model' ? null : layouts.find((page) => page.id === space) ?? null)
    const currentPage = () => activeLayout() ?? layouts[0] ?? null

    // 右键菜单是本面板自己的交互（不属于功能区）；命令仍走同一张注册表。
    const contextMenu = createContextMenu()

    /** 派发一条命令栏消息（底部 dock 的命令标签订阅）。 */
    function emitMessage(kind, text) {
      if (typeof text !== 'string' || text.trim() === '') return
      try {
        window.dispatchEvent(new CustomEvent('bio:draft-command-message', { detail: { kind, text } }))
      } catch {
        // 无 CustomEvent 的老环境/Node 测试：命令栏只是收不到历史，不影响绘图
      }
    }

    /** 派发当前命令提示（active=false 表示回到空闲）。 */
    function emitPrompt(prompt) {
      promptState = prompt
      try {
        window.dispatchEvent(new CustomEvent('bio:draft-command-prompt', { detail: prompt }))
      } catch {
        // 同上
      }
    }

    /**
     * 当前命令的逐步提示。
     *
     * 点序会话按 `TOOLS[tool].steps` 取"第几个点该点哪里"；没有 steps 的
     * 工具退回 hint（例如修剪/延伸这类一次点击的命令）。
     */
    function computePrompt() {
      if (pendingText !== null) {
        const annotationTool = pendingText.tool
        if (pendingText.step === 'height') {
          return {
            text: t("cad.viewport.text-height-enter-uses-default-esc-cancels"),
            active: true,
            tool: annotationTool,
            step: 'height',
            awaitingText: false,
            acceptsNumber: true,
            chips: buildPromptChips(annotationTool, [], { active: true }),
          }
        }
        if (pendingText.step === 'angle') {
          return {
            text: t("cad.viewport.rotation-angle-degrees-enter-uses-0-esc-cancels"),
            active: true,
            tool: annotationTool,
            step: 'angle',
            awaitingText: false,
            acceptsNumber: true,
            chips: buildPromptChips(annotationTool, [], { active: true }),
          }
        }
        return {
          text: t("cad.viewport.enter-the-text-content-and-press-enter-to-confir"),
          active: true,
          tool: annotationTool,
          step: 'text',
          awaitingText: true,
          acceptsNumber: false,
          chips: buildPromptChips(annotationTool, [], { active: true }),
        }
      }
      if (space === 'layout') {
        return {
          text: selectedViewportId === null
            ? t("cad.viewport.layout-space-click-on-the-viewport-to-view-modif")
            : t("cad.viewport.layout-space-viewport-p0-selected-del-to-delete", { p0: String(selectedViewportId) }),
          active: true,
          step: 'layout',
        }
      }
      // AutoCAD 点击-点击框选：第一点落下后提示"指定对角点"。
      if ((tool === 'select' || modifySession?.awaitingSelection) && boxAnchor !== null) {
        return {
          text: t("cad.viewport.specify-the-diagonal-point-esc-right-click-to-ca"),
          active: true,
          tool,
          step: 'box',
        }
      }
      if (modifySession !== null && !modifySession.done) {
        return modifySession.prompt()
      }
      const info = TOOLS[tool]
      if (info === undefined) return { text: '', active: false }
      if (session === null || (tool === 'select' && pendingText === null)) {
        return { text: '', active: false }
      }
      // dimLinear / dimAligned：初始无点按 Enter 进入「点选单条线段」模式。
      if (session.segmentPick === true) {
        return {
          text: t("cad.viewport.p0-click-on-a-line-enter-returns-to-manually-spe", { p0: String(info.label) }),
          active: true,
          tool,
          step: 'segment',
          awaitingText: false,
          acceptsNumber: false,
          toolOptions: [],
          chips: buildPromptChips(tool, [], { active: true }),
        }
      }
      const steps = info.steps
      const placed = session.started ? session.pending.length : 0
      let stepText =
        Array.isArray(steps) && steps.length > 0
          ? steps[Math.min(placed, steps.length - 1)]
          : info.hint ?? ''
      if ((tool === 'dimLinear' || tool === 'dimAligned') && placed === 0) {
        stepText = t("cad.viewport.p0-enter-to-select-a-single-line", { p0: String(stepText) })
      }
      if (tool === 'circle' && session.started && session.mode === 'diameter') {
        stepText = t("cad.viewport.specify-the-diameter-or-radius-r-of-the-circle")
      } else if (tool === 'rectangle' && session.started && session.mode === 'dimensions') {
        stepText = session.rectLength === null
          ? t("cad.viewport.specify-the-length-of-the-rectangle-or-enter-len")
          : t("cad.viewport.specify-the-width-of-the-rectangle-definite-leng", { p0: String(session.rectLength) })
      }
      const toolOptions = typeof session.toolOptions === 'function' ? session.toolOptions() : []
      const canFinish =
        (tool === 'polyline' && session.started && session.pending.length >= 2) ||
        (tool === 'break' && session.started)
      return {
        text: t('cad.list.colon-pair', { left: String(info.label), right: String(stepText) }),
        active: true,
        tool,
        step: placed,
        placed,
        toolOptions,
        acceptsNumber: session.started,
        chips: buildPromptChips(tool, toolOptions, { active: true, canFinish }),
      }
    }

    /** prompt 事件与状态事件一起刷新：dock 的提示行跟着工具/点序走。 */
    function refreshPrompt() {
      const prompt = computePrompt()
      emitPrompt(prompt)
      // 提示失活（命令结束/取消）时，上一次输入的回显不能留在下一轮。
      if (prompt.active !== true && draftCommandInput !== '') draftCommandInput = ''
      refreshDynamicInput()
    }

    function setTool(next) {
      // 布局空间只读模型几何：绘图/编辑命令在这里没有落点（AutoCAD 的图纸
      // 空间允许注释，但本插件的标注与编辑都按模型坐标工作，硬做会写错空间）。
      // 明确拒绝并说明去哪做，而不是在纸面坐标系里画出一堆模型坐标图元。
      if (space !== 'model' && next !== 'select') {
        const label = TOOLS[next]?.label ?? next
        flashStatus(t("cad.viewport.the-layout-space-does-not-support-p0-please-swit", { p0: String(label) }))
        emitMessage('error', t("cad.viewport.the-layout-space-does-not-support-p0-please-swit", { p0: String(label) }))
        return
      }
      tool = next
      const commandId = `tool:${next}`
      // 注释类工具落「标注」层（没有该层才退回当前层）；其余落当前层。
      const sessionLayer =
        TOOLS[next]?.annotation === true && layerNames.includes(t("cad.commands.dimension"))
          ? t("cad.commands.dimension")
          : editor.inkLayer
      // 只有引导式修改命令走 modifySession；其余 session / points 走 createToolSession
      modifySession = GUIDED_MODIFY_TOOLS.has(next)
        ? createModifySession(next, {
            editor,
            params,
            offsetDistance,
            onOffsetDistance: (value) => {
              offsetDistance = value
            },
            explodeBlocks: explodeBlockSelection,
            hitTolerance: () => 8 / view.scale,
          })
        : null
      session = modifySession === null && needsPointSession(commandId)
        ? createToolSession(next, sessionLayer, {
            dimStyle: dimStyleCurrent,
            textStyle: textStyleCurrent,
            textHeight: currentTextHeight(),
          })
        : null
      // 换工具就丢掉"已选第一条线"、未提交的文字输入与未完成的框选起点。
      pending.id = null
      pendingText = null
      draftCommandInput = ''
      boxAnchor = null
      selectionBox = null
      selectionCrossing = false
      if (next !== 'select') {
        emitMessage('echo', t("cad.viewport.command-p0", { p0: String(TOOLS[next]?.label ?? next) }))
      }
      // 已有预选时 ERASE/EXPLODE 跳过"选择对象"并立即执行（AutoCAD Verb-Noun）。
      if (modifySession !== null && modifySession.stage === 'apply') {
        refreshPrompt()
        refresh()
        applyModifyResult(modifySession.finish())
        return
      }
      refreshPrompt()
      refresh()
    }

    /**
     * 统一分发：注册表里的条目按 `kind` 处理，面板不再写 if 链。
     *
     * 新增命令只动 `commands.js`——这里不需要改。
     */
    function handleCommand(command) {
      const entry = COMMANDS[command]
      if (entry === undefined) return

      // 后端能力不足的命令：功能区已置灰，这里兜住命令栏/脚本/AI 的调用。
      if (typeof entry.unavailable === 'string') {
        flashStatus(entry.unavailable)
        emitMessage('error', entry.unavailable)
        return
      }

      if (entry.kind === 'toggle') {
        const active = !entry.get(commandContext())
        entry.set(commandContext(), active)
        emitMessage('info', t('cad.list.colon-pair', { left: String(entry.label), right: String(active ? t("cad.tooltable.on") : t("cad.tooltable.off")) }))
        refresh()
        return
      }
      lastCommand = command
      if (command.startsWith('tool:')) {
        setTool(command.slice('tool:'.length))
        return
      }
      emitMessage('echo', t("cad.viewport.command-p0", { p0: String(entry.label) }))
      void Promise.resolve(entry.run(commandContext())).then((result) => {
        if (result === undefined) return
        flashStatus(resultText(result))
        refresh()
      })
    }

    let statusOverride = null
    let statusTimer = 0
    function flashStatus(text) {
      statusOverride = text
      // 同一条文案也进命令栏历史：画布上的浮层 1.8s 后消失，历史留下来可回查。
      emitMessage('result', text)
      clearTimeout(statusTimer)
      statusTimer = setTimeout(() => {
        statusOverride = null
        draw()
      }, 1800)
      // 立即可见：调用方不一定紧跟着 refresh（异步命令的分支返回尤其如此）
      draw()
    }

    /** 调宿主接口；非 2xx 时把服务端给的错误原样抛出来。 */
    async function postJson(path, payload) {
      const response = await fetch(path, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify(payload),
      })
      const body = await response.json().catch(() => ({}))
      if (!response.ok) throw new Error(body.error ?? `HTTP ${response.status}`)
      return body
    }

    /** 编辑器图元 → 几何内核输入（带 id 的扁平图元）。 */
    const toGeometryEntity = (entity) => ({
      id: entity.id,
      kind: entity.kind,
      layer: entity.layer,
      points: entity.points,
    })

    /**
     * 场景结果应用后：服务端已经做了同样的替换，失效键推到当前版本。
     *
     * 若结果里有段落没带 id（说明不是场景通道给的），保守起见直接丢弃场景。
     */
    function resyncScene(result) {
      if (scene.handle === null) return
      const tagged = result.splits.every((split) =>
        split.pieces.every((piece) => typeof piece.id === 'number'),
      )
      if (!tagged) {
        void postJson('/api/draft/scene/drop', { handle: scene.handle }).catch(() => {})
        scene = { handle: null, key: '' }
        return
      }
      scene.key = sceneKey()
    }

    /** 场景的失效键：图纸版本 + 隐藏图层。 */
    const sceneKey = () => `${editor.version}:${[...editor.hiddenLayers].sort().join(',')}`

    /**
     * 取（必要时重建）场景句柄。
     *
     * 同一份图纸连续做「交点打断 / 批量修剪 / 批量延伸」时只有第一次上传图元，
     * 之后每次请求体只有一个句柄。任何本地编辑（version 变化）都会让场景失效。
     */
    async function ensureScene(entities) {
      const key = sceneKey()
      if (scene.handle !== null && scene.key === key) return scene.handle
      if (scene.handle !== null) {
        void postJson('/api/draft/scene/drop', { handle: scene.handle }).catch(() => {})
        scene = { handle: null, key: '' }
      }
      const response = await fetch('/api/draft/scene', {
        method: 'POST',
        headers: { 'content-type': 'application/octet-stream' },
        body: encodeEntities(entities),
      })
      if (!response.ok) throw new Error(`HTTP ${response.status}`)
      const payload = await response.json()
      scene = { handle: payload.handle, key }
      return scene.handle
    }

    /**
     * 在**全部交点**处批量打断。
     *
     * 有选中就只处理选中（用户选对象就是明确指定了范围），
     * 没选中才处理当前可见的全部图元。
     *
     * 几何运算在 draft-geom（Rust → WASM），客户端不做批量求交：
     * 整张图的图元对数量是平方级，逐对跨边界不划算。
     */
    /**
     * 命令执行上下文：注册表里的 run(ctx) 需要的一切都从这里拿。
     *
     * 上下文按调用时构造（`scale` 是 getter），不缓存视图状态。
     */
    const commandContext = () => ({
      editor,
      params,
      pending,
      /** 插件 facade（对话框/面板切换）；换工作区重挂时由 index.js 重新指向。 */
      get api() {
        return api
      },
      /** 宿主注入的对话框入口（见 index.js 的 `window.__draftCadUi`）。 */
      get ui() {
        return globalThis.window?.__draftCadUi ?? null
      },
      snapOptions,
      get snapEnabled() {
        return snapEnabled
      },
      set snapEnabled(value) {
        snapEnabled = value
      },
      get orthoEnabled() {
        return orthoEnabled
      },
      set orthoEnabled(value) {
        orthoEnabled = value
      },
      get gridEnabled() {
        return gridEnabled
      },
      set gridEnabled(value) {
        gridEnabled = value
      },
      get scale() {
        return view.scale
      },
      flashStatus,
      refresh,
      fit,
      draw,
      exportDxf,
      /** 由命令启动一个点序工具（块插入：先点插入点，再选块名）。 */
      startTool: (name) => setTool(name),
      postJson,
      encodeEntities,
      decodeBreak,
      decodeSplits,
      ensureScene,
      resyncScene,
      toGeometryEntity,
    })

    /** 执行注册表里的命令并显示结果文案。 */
    const runRegistered = (commandId, payload) => {
      const result = COMMANDS[commandId].run(commandContext(), payload)
      flashStatus(resultText(result))
      refreshPrompt()
      refresh()
      return result
    }

    /** 右键菜单的动作（与命令注册表同一套执行入口）。 */
    function runContextAction(item) {
      if (item.id === 'finish') {
        if (modifySession !== null) {
          applyModifyResult(modifySession.finish())
          return
        }
        if (session !== null && session.started) {
          commit(session.finish())
          refresh()
        }
        return
      }
      if (item.id === 'cancel') {
        session?.cancel()
        modifySession = null
        pending.id = null
        setTool('select')
        return
      }
      if (item.id === 'selectAll') {
        editor.setSelection(editor.visibleEntities().map((entity) => entity.id))
        refresh()
        return
      }
      if (item.command !== undefined) handleCommand(item.command)
    }

    /** 执行可能异步的命令（批量操作走网络）。 */
    const runImmediate = async (commandId) => {
      const result = await COMMANDS[commandId].run(commandContext())
      flashStatus(resultText(result))
      refresh()
      return result
    }

    function applyModifyResult(result) {
      if (result === null || result === undefined) {
        refreshPrompt()
        refresh()
        return
      }
      if (typeof result.message === 'string' && result.message !== '') {
        if (result.done) flashStatus(result.message)
        else if (result.changed) flashStatus(result.message)
        else emitMessage('hint', result.message)
      }
      if (result.done) {
        modifySession = null
        setTool('select')
        return
      }
      refreshPrompt()
      refresh()
    }

    /** 统一处理工具会话的产出：绘制落图元，点序命令交给注册表。 */
    function commit(result) {
      if (result.discardedReason) flashStatus(result.discardedReason)
      if (result.awaitingText === true) {
        // 文字/引线：点已收齐，先按 AutoCAD 顺序确认字高/旋转角（Enter 默认），
        // 最后才进入文字内容输入；内容提交后才落图元。
        pendingText = {
          anchor: result.anchor,
          tool,
          step: 'height',
          defaultHeight: currentTextHeight(),
          textHeight: null,
          rotation: null,
        }
        refreshPrompt()
        emitMessage(
          'hint',
          t("cad.viewport.please-enter-p0-height-enter-uses-default-p1", { p0: String(pendingText.tool === 'leader' ? t("cad.viewport.leader-text") : t("cad.commands.text")), p1: String(pendingText.defaultHeight) }),
        )
        refresh()
        return
      }
      if (result.entities.length > 0) {
        const ids = editor.addEntities(result.entities, TOOLS[tool].label)
        emitMessage('info', t("cad.viewport.p0-p1-entities-created", { p0: String(TOOLS[tool]?.label ?? tool), p1: String(ids.length) }))
      }
      if (result.points !== undefined && result.points.length > 0) {
        const commandId = `tool:${tool}`
        if (COMMANDS[commandId]?.run !== undefined) runRegistered(commandId, result.points)
      }
      refreshPrompt()
    }

    /**
     * 初始提示处 Enter：在「手动指定两点」与「点选单条线段」间切换
     * （仅 dimLinear / dimAligned）。返回是否消费了这次空回车。
     */
    function toggleSegmentPickMode() {
      if (session === null || typeof session.toggleSegmentPick !== 'function') return false
      if (session.started) return false
      const next = session.toggleSegmentPick()
      if (next === null) return false
      emitMessage('hint', next ? t("cad.viewport.click-single-line-mode-please-click-a-line-esc-t") : t("cad.viewport.returned-to-manually-specifying-extension-line-o"))
      refresh()
      return true
    }

    /** 从点击位置的图元取出被点中的线段端点（支持 line 与 polyline 的单段）。 */
    function segmentOfEntityAt(entity, worldX, worldY, tolerance) {
      if (entity === null || entity === undefined) return null
      const points = Array.isArray(entity.points) ? entity.points : []
      if (entity.kind === 'line') {
        if (!(points.length >= 4)) return null
        const values = [points[0], points[1], points[2], points[3]]
        if (!values.every(Number.isFinite)) return null
        return [
          [points[0], points[1]],
          [points[2], points[3]],
        ]
      }
      if (entity.kind === 'polyline') {
        let best = null
        let bestDistance = Infinity
        for (let index = 0; index + 3 < points.length; index += 2) {
          const [x1, y1, x2, y2] = [points[index], points[index + 1], points[index + 2], points[index + 3]]
          if (![x1, y1, x2, y2].every(Number.isFinite)) continue
          const distance = distanceToSegment(worldX, worldY, x1, y1, x2, y2)
          if (distance <= tolerance && distance < bestDistance) {
            bestDistance = distance
            best = [
              [x1, y1],
              [x2, y2],
            ]
          }
        }
        return best
      }
      return null
    }

    /** 线段点选模式下的一次点击：必须点中一条直线段，否则留在选择模式并提示。 */
    function pickDimensionSegment(worldX, worldY) {
      if (session === null || typeof session.pickSegment !== 'function') return
      const tolerance = 8 / view.scale
      const hitId = editor.hitTest(worldX, worldY, tolerance)
      const entity =
        hitId === null ? null : editor.entities.find((item) => item.id === hitId) ?? null
      const segment = segmentOfEntityAt(entity, worldX, worldY, tolerance)
      if (segment === null) {
        emitMessage(
          'hint',
          entity === null
            ? t("cad.viewport.unpointed-midline-please-click-a-line-esc-to-can")
            : t("cad.viewport.only-lines-can-be-selected-the-current-entity-is"),
        )
        refresh()
        return
      }
      const result = session.pickSegment(segment)
      if (result?.handled !== true) {
        emitMessage('hint', result?.message ?? t("cad.viewport.the-line-cannot-be-used-please-click-again-esc-t"))
        refresh()
        return
      }
      emitMessage('hint', t("cad.viewport.line-segment-selected-please-specify-the-dimensi"))
      refresh()
    }

    // ── 视图 ──────────────────────────────────────────────────
    /** 整张图的包围盒：逐图元算出再合并（与工具层的范围查询共用一份）。 */
    /** 一组图元的包围盒；没有可测几何时返回 null。 */
    function boundsOfEntities(entities) {
      let minX = Infinity
      let minY = Infinity
      let maxX = -Infinity
      let maxY = -Infinity
      for (const entity of entities) {
        const bounds = entityBounds(entity)
        if (bounds === null) continue
        minX = Math.min(minX, bounds.minX)
        minY = Math.min(minY, bounds.minY)
        maxX = Math.max(maxX, bounds.maxX)
        maxY = Math.max(maxY, bounds.maxY)
      }
      if (!Number.isFinite(minX)) return null
      return { minX, minY, maxX, maxY }
    }

    const computeBBox = () => boundsOfEntities(editor.visibleEntities())

    /** 按包围盒设置模型视图（fit 与"定位插入"共用）。 */
    function applyFit(bbox) {
      const spanX = Math.max(bbox.maxX - bbox.minX, 1e-6)
      const spanY = Math.max(bbox.maxY - bbox.minY, 1e-6)
      const padding = 0.86
      view.scale = Math.min((width() / spanX) * padding, (height() / spanY) * padding)
      view.offsetX = -((bbox.minX + bbox.maxX) / 2) * view.scale
      view.offsetY = -((bbox.minY + bbox.maxY) / 2) * view.scale
    }

    const fit = () => {
      if (space !== 'model') {
        fitLayoutView()
        return
      }
      const bbox = computeBBox()
      if (!bbox) return
      applyFit(bbox)
    }

    /** 把当前状态交给绘制模块（模块只读，不持有状态）。 */
    const draw = () =>
      drawScene({
        context, width, height, scale: view.scale, error, drawing, editor,
        session: modifySession ?? session,
        hover, lastSnap, pendingTarget: pending.id, selectionBox, drag, tool, snapOptions,
        snapEnabled, gridEnabled, hoverGrip, toScreen, hud, status, statusOverride,
        // M2：画布状态栏的「● 未保存」标记（与 commandState().dirty 同源）。
        dirty: isDirty(),
        // 点击-点击框选：橡皮筋方向（交叉绿 / 窗口蓝）与"指定对角点"状态
        selectionCrossing,
        boxSelectPending: boxAnchor !== null,
        // P325：图层颜色来自文档（缺省由 paint.js 的色板决定）
        layerColors: Object.fromEntries(layerColors),
        // 标注 / 文字样式：渲染按图元的 style 名查表（缺失回退 Standard）
        styles: { dimStyles, textStyles },
        // P314：布局空间、外部参照与视口
        space,
        layouts,
        layout: activeLayout(),
        layoutView,
        selectedViewportId,
        // 块编辑隔离显示：其它图元已从 editor 里换出，外部参照也不能留在画布上。
        xrefs: blockEdit === null ? xrefEntitiesForPick() : [],
        paperToScreen,
        paperEntities,
      })

    /* ── 十字光标 / 拾取框（覆盖层） ─────────────────────────── */

    /** 重绘十字光标覆盖层（只在指针移动/尺寸变化时调用，不碰主画布）。 */
    function drawCrosshairLayer() {
      if (!cursorInside) return
      paintCrosshair(crosshairContext, {
        x: cursorPoint.x,
        y: cursorPoint.y,
        width: width(),
        height: height(),
      })
    }

    /** 指针在画布内：显示覆盖层并更新到当前 CSS 像素位置。 */
    function updateCursor(screenX, screenY) {
      // 指针捕获（拖拽夹点/中键平移）会把画布外的事件也送到这里：
      // 出了画布就不该有十字光标（与 pointerleave 同一口径）。
      if (screenX < 0 || screenY < 0 || screenX > width() || screenY > height()) {
        hideCursor()
        return
      }
      cursorPoint.x = screenX
      cursorPoint.y = screenY
      if (!cursorInside) {
        cursorInside = true
        crosshairLayer.style.display = 'block'
      }
      drawCrosshairLayer()
      refreshDynamicInput()
    }

    /** 指针离开画布：隐藏覆盖层（系统指针在画布内本来就是隐藏的）。 */
    function hideCursor() {
      if (!cursorInside) return
      cursorInside = false
      crosshairLayer.style.display = 'none'
      // 清掉上一帧，避免覆盖层再次显示时残留一条旧十字线。
      crosshairContext.clearRect(0, 0, width(), height())
      refreshDynamicInput()
    }

    /** 动态输入气泡：隐藏并丢掉缓存文本（下次显示重新计算）。 */
    function hideDynamicInput() {
      if (dynamicInput.style.display !== 'none') dynamicInput.style.display = 'none'
      if (dynamicInputText !== '') {
        dynamicInput.textContent = ''
        dynamicInputText = ''
      }
    }

    /**
     * 刷新光标旁动态输入气泡（ADR-0068 M3）。
     *
     * 只读写这一块 DOM，不调用 draw()/refresh()：指针每移动一次都走这里，
     * 不能借此触发整图重绘。可见性条件由 dynamic-input.js 判定。
     */
    function refreshDynamicInput() {
      const visible = shouldShowDynamicInput({
        enabled: dynamicInputEnabled,
        inside: cursorInside,
        space,
        promptActive: promptState.active === true,
      })
      if (!visible) {
        hideDynamicInput()
        return
      }
      // 参考点口径与命令栏直接距离/极坐标一致（会话上一点 / 待确认文字定位点）。
      const reference = lastPendingPoint()
      const text = buildDynamicInputText({
        reference,
        cursor: [hover.worldX, hover.worldY],
        draft: draftCommandInput,
      })
      if (text === '') {
        hideDynamicInput()
        return
      }
      const textChanged = dynamicInputText !== text
      if (textChanged) {
        dynamicInput.textContent = text
        dynamicInputText = text
      }
      // 先显示再量尺寸：隐藏元素量到的宽高都是 0，首次定位会算错 clamp。
      if (dynamicInput.style.display !== 'block') dynamicInput.style.display = 'block'
      if (textChanged) {
        // 只有文本变化才可能改变气泡尺寸；指针移动复用缓存，不触发额外布局。
        dynamicInputWidth = Number(dynamicInput.offsetWidth) || 0
        dynamicInputHeight = Number(dynamicInput.offsetHeight) || 0
      }
      const position = placeDynamicInput({
        pointerX: cursorPoint.x,
        pointerY: cursorPoint.y,
        bubbleWidth: dynamicInputWidth,
        bubbleHeight: dynamicInputHeight,
        viewportWidth: width(),
        viewportHeight: height(),
      })
      const left = `${position.left}px`
      const top = `${position.top}px`
      if (dynamicInput.style.left !== left) dynamicInput.style.left = left
      if (dynamicInput.style.top !== top) dynamicInput.style.top = top
    }

    /**
     * 主画布与覆盖层按 devicePixelRatio 重建后备缓冲。
     *
     * 覆盖层只画 1 CSS px 线：transform 交给 DPR，绘制坐标仍是 CSS 像素，
     * Retina 上得到 1 物理像素对齐的线（paint.js 里再补 0.5 像素对齐）。
     */
    function resizeBackingStores() {
      const dpr = Math.min(window.devicePixelRatio || 1, 2)
      canvas.width = Math.round(width() * dpr)
      canvas.height = Math.round(height() * dpr)
      context.setTransform(dpr, 0, 0, dpr, 0, 0)
      crosshairLayer.width = Math.round(width() * dpr)
      crosshairLayer.height = Math.round(height() * dpr)
      crosshairContext.setTransform(dpr, 0, 0, dpr, 0, 0)
      drawCrosshairLayer()
      // 尺寸变化后把气泡重新夹回新的可视区域（不触发主画布重绘）。
      refreshDynamicInput()
    }

    /* ── 点击-点击框选（AutoCAD） ─────────────────────────────── */

    /** 丢弃未完成的框选（不碰选择集；取消/切换工具/切换空间共用）。 */
    function clearBoxSelection() {
      boxAnchor = null
      selectionBox = null
      selectionCrossing = false
    }

    /** Esc / 右键取消框选：清掉橡皮筋并结束"指定对角点"提示。 */
    function cancelBoxSelection() {
      clearBoxSelection()
      refreshPrompt()
      draw()
    }

    /**
     * 完成框选（第二次左键）。
     *
     * 两次点击几乎重合 = 单击空白：AutoCAD 在这种情况下清空选择，而不是
     * 得到一个零面积窗口。判定用屏幕像素（3px），与缩放无关。
     */
    function finishBoxSelection(screenX, screenY) {
      const anchor = boxAnchor
      if (anchor === null) return
      const [worldX, worldY] = toWorld(screenX, screenY)
      const samePoint = Math.abs(screenX - anchor.startX) + Math.abs(screenY - anchor.startY) <= 3
      clearBoxSelection()
      if (samePoint) {
        if (!anchor.additive) {
          editor.clearSelection()
          flashStatus(t("cad.viewport.selection-cleared"))
        }
        refresh()
        return
      }
      const rect = rectFromPoints(anchor.startWorldX, anchor.startWorldY, worldX, worldY)
      // 从左往右 = 窗口（全包），从右往左 = 交叉（碰到）
      const mode = selectionMode(anchor.startWorldX, worldX)
      const ids = selectInRect(editor.visibleEntities(), rect, mode)
      if (modifySession?.awaitingSelection === true) {
        if (!samePoint && ids.length > 0) {
          if (anchor.additive) {
            // Shift + 框选：从当前选择集移除（AutoCAD 习惯）。
            const removed = editor.removeSelection(ids)
            flashStatus(t("cad.viewport.p0remove-p1-entities", { p0: String(mode === 'window' ? t("cad.viewport.window") : t("cad.viewport.crossing")), p1: String(removed) }))
          } else {
            const merged = new Set(editor.selection)
            for (const id of ids) merged.add(id)
            editor.setSelection([...merged])
            flashStatus(t("cad.viewport.p0-p1-entities-selected", { p0: String(mode === 'window' ? t("cad.viewport.window-selection") : t("cad.viewport.crossing-selection")), p1: String(merged.size) }))
          }
        }
        refreshPrompt()
        refresh()
        return
      }
      if (anchor.additive) {
        // Shift + 框选：从选择集里移除（AutoCAD 习惯）
        const removed = editor.removeSelection(ids)
        flashStatus(t("cad.viewport.p0remove-p1-entities", { p0: String(mode === 'window' ? t("cad.viewport.window") : t("cad.viewport.crossing")), p1: String(removed) }))
      } else {
        editor.setSelection(ids)
        flashStatus(
          t("cad.viewport.p0-select-p1-entities", { p0: String(mode === 'window' ? t("cad.viewport.window-selection") : t("cad.viewport.crossing-selection")), p1: String(ids.length) }),
        )
      }
      refresh()
    }

    /**
     * 视口状态快照：外壳功能区的 enabled/checked 全部从这里读。
     *
     * 只给**可序列化的纯数据**（不暴露 editor 实例）：插件绑定外壳命令时
     * 不需要知道编辑器内部结构，测试也能直接构造一份快照。
     */
    function commandState() {
      const layout = activeLayout()
      const selectedViewport =
        layout === null
          ? null
          : layout.viewports.find((viewport) => viewport.id === selectedViewportId) ?? null
      return {
        ready: true,
        drawingLoaded: drawing !== null,
        tool,
        snapEnabled,
        orthoEnabled,
        gridEnabled,
        dynamicInputEnabled,
        snapOptions: { ...snapOptions },
        selected: editor.selection.size,
        selectedPolylines: editor.selectedPolylines(),
        selectedBlocks: editor.entities.filter(
          (entity) => entity.kind === 'insert' && editor.selection.has(entity.id),
        ).length,
        canUndo: editor.stack.canUndo,
        canRedo: editor.stack.canRedo,
        entityCount: editor.entities.length,
        // 本次打开的加载事实：格式 / 只读 / 截断 / 总实体数。
        // 状态栏与验收脚本读它；旧服务端没有这些字段时是 null/安全默认。
        loadState: loadInfo,
        // ── P314 ──
        // `space` 给"语义空间"（model/layout），`spaceId` 才是具体布局 id：
        // 功能区/状态栏/属性面板只关心"是不是布局"，拿 id 去比会永远不相等。
        space: space === 'model' ? 'model' : 'layout',
        spaceId: space === 'model' ? null : space,
        spaceName: layout?.name ?? t("cad.commands.model-space"),
        fileName: currentFile?.name ?? null,
        filePath: currentFile?.path ?? null,
        /** 2D 的「● 未保存」：命令栈深度与上次保存/打开的基线不同。 */
        dirty: isDirty(),
        selectedViewport: selectedViewport?.id ?? null,
        xrefCount: xrefs.length,
        groupCount: groups.length,
        groupImport: groupImport,
        blockCount: blockSummaries().length,
        blockRows: blockRowsState(),
        // 当前标注 / 文字样式（功能区勾选态、状态栏、命令栏提示读它）。
        dimStyleCurrent,
        textStyleCurrent,
        dimStyleCount: dimStyles.length,
        textStyleCount: textStyles.length,
        // 2D-B：未加载的块（状态栏/块管理器读；按插入次数排序）。
        missingBlocks: getMissingBlocks().length,
        missingBlockRows: getMissingBlocks(),
        blockEntitiesSkipped: loadInfo?.blockEntitiesSkipped ?? 0,
        blocksMode: loadInfo?.blocksMode ?? 'all',
        editingBlock: blockEdit?.name ?? null,
        blockEditActive: blockEdit !== null,
        clipboardCount: clipboard.length,
        clipboard: clipboard.length > 0,
      }
    }

    /**
     * 执行一条注册表命令（外壳按钮/快捷键/脚本共用）。
     *
     * @returns {boolean} 命令 id 是否存在于注册表；不存在时返回 false 而不是抛错
     *          （外壳里的按钮可能来自旧版本插件，失败要可读）。
     */
    function executeCommand(commandId) {
      if (typeof commandId !== 'string' || COMMANDS[commandId] === undefined) return false
      handleCommand(commandId)
      return true
    }

    /**
     * 状态变化通知：派发 window 事件（不直接摸 shell）。
     *
     * 用事件而不是保存一个回调：视口会随工作区重挂，而插件只注册一次；
     * 事件让"新视口"天然接上同一个监听器，不需要在挂载时重新接线。
     */
    function notifyStateChanged() {
      try {
        window.dispatchEvent(new CustomEvent('bio:draft-state-change'))
      } catch {
        // 测试桩/老环境没有 CustomEvent：功能区只是不自动刷新，不影响绘图
      }
    }

    const refresh = () => {
      // 块插入的显示几何是派生数据：图元/块定义一变就重算（不写进文件）。
      if (blocks.length > 0 || editor.entities.some((entity) => entity.kind === 'insert')) {
        refreshInsertPreviews()
      }
      // 2D-B：画布中央的缺块提示（getMissingBlocks 有缓存，不扫大图）。
      const missingNow = getMissingBlocks()
      const missingText =
        missingNow.length === 0
          ? ''
          : t("cad.viewport.p0-chunks-not-loaded-click-here-to-open-the-chun", { p0: String(formatCount(missingNow.length)) })
      if (missingNotice.textContent !== missingText) missingNotice.textContent = missingText
      missingNotice.style.display = missingText === '' ? 'none' : 'block'
      draw()
      refreshPrompt()
      renderLayoutStrip()
      renderBlockBar()
      // 选择/撤销栈/捕捉/当前工具/图纸装载都会走到这里：外壳按钮的
      // enabled 与勾选态因此实时跟随，不需要用户切页签才更新。
      notifyStateChanged()
    }

    // ── 指针交互 ──────────────────────────────────────────────
    const localPoint = (event) => {
      const rect = canvas.getBoundingClientRect()
      return { screenX: event.clientX - rect.left, screenY: event.clientY - rect.top }
    }

    /** 光标附近的夹点（屏幕 7px 容差）。 */
    const gripsAt = (x, y) => {
      const tolerance = 7 / view.scale
      let best = null
      let bestDistance = Infinity
      for (const grip of editor.grips()) {
        const distanceToGrip = Math.hypot(grip.x - x, grip.y - y)
        if (distanceToGrip <= tolerance && distanceToGrip < bestDistance) {
          best = grip
          bestDistance = distanceToGrip
        }
      }
      return best
    }

    const syncHover = (event) => {
      const { screenX, screenY } = localPoint(event)
      // 布局空间用纸面坐标：同一个 hover 字段既可以是模型点，也可以是纸面点，
      // 指针处理按 space 分支解释（不在纸面上做捕捉/夹点）。
      const [worldX, worldY] = screenToSpace(screenX, screenY)
      if (space !== 'model') {
        lastSnap = null
        hoverGrip = null
        hover.x = screenX
        hover.y = screenY
        hover.worldX = worldX
        hover.worldY = worldY
        // 十字光标跟手：位置每帧更新，但只重绘覆盖层，不触发整张图纸重画。
        updateCursor(screenX, screenY)
        return { screenX, screenY, worldX, worldY }
      }
      // 捕捉容差按屏幕像素给，换算到世界坐标
      const tolerance = 10 / view.scale
      const options = snapEnabled
        ? snapOptions
        : { endpoint: false, midpoint: false, intersection: false }
      // 垂足/切点需要"从哪个点出发"：有已放置点时取最后一个
      const activeSession = modifySession ?? session
      const pendingPoints = activeSession !== null && activeSession.started ? activeSession.pending : []
      const from =
        pendingPoints.length > 0
          ? { x: pendingPoints[pendingPoints.length - 1][0], y: pendingPoints[pendingPoints.length - 1][1] }
          : null
      // 外部参照是真实引用几何：参与捕捉（AutoCAD 的参照默认可捕捉），
      // 但不参与选择/编辑——它们不在 editor.entities 里。
      const snapTargets = [...editor.visibleEntities(), ...xrefEntitiesForPick()]
      const resolved = resolvePoint(snapTargets, worldX, worldY, tolerance, options, from)
      let x = resolved.x
      let y = resolved.y
      // 正交：从一个已有点出发时只走水平/垂直（捕捉命中时让捕捉优先）
      if (orthoEnabled && resolved.snap === null && pendingPoints.length > 0) {
        const [lastX, lastY] = pendingPoints[pendingPoints.length - 1]
        if (Math.abs(x - lastX) >= Math.abs(y - lastY)) y = lastY
        else x = lastX
      }
      lastSnap = resolved.snap
      hoverGrip =
        tool === 'select' && drag === null ? gripsAt(x, y) : drag?.mode === 'grip' ? hoverGrip : null
      hover.x = screenX
      hover.y = screenY
      hover.worldX = x
      hover.worldY = y
      // 先更新 hover 再刷新光标/HUD：气泡的长度/角度用的是这一帧的点，不是上一帧。
      updateCursor(screenX, screenY)
      return { screenX, screenY, worldX: x, worldY: y }
    }

    const onPointerDown = (event) => {
      if (event.button === 2) {
        // 夹点拖动中右键 = 取消并还原
        if (drag !== null && drag.mode === 'grip') {
          const byId = new Map(editor.entities.map((entity) => [entity.id, entity]))
          for (const saved of drag.snapshot) {
            const entity = byId.get(saved.id)
            if (entity) entity.points = [...saved.points]
          }
          drag = null
          hoverGrip = null
          refresh()
          return
        }
        // 框选待定时右键 = 取消框选（不弹快捷菜单）
        if (boxAnchor !== null) {
          cancelBoxSelection()
          return
        }
        // 右键 = 快捷菜单（AutoCAD 习惯）
        const items = contextMenuItems({
          sessionActive: tool !== 'select' || session !== null,
          hasSelection: editor.selection.size > 0,
          lastCommand,
          lastCommandLabel: lastCommand === null ? undefined : COMMANDS[lastCommand]?.label,
        })
        contextMenu.open(event.clientX, event.clientY, items, runContextAction)
        return
      }
      // 中键平移（与 AutoCAD 一致：左键留给选择，中键留给平移）
      if (event.button === 1) {
        event.preventDefault()
        // 中键双击 = 缩放到全图（AutoCAD 的默认行为）
        const now = performance.now()
        if (now - lastMiddleDown < 350) {
          lastMiddleDown = 0
          fit()
          draw()
          return
        }
        lastMiddleDown = now
        const point = localPoint(event)
        const layoutSpace = space !== 'model'
        drag = {
          mode: 'pan',
          startX: point.screenX,
          startY: point.screenY,
          originX: layoutSpace ? layoutView.offsetX : view.offsetX,
          originY: layoutSpace ? layoutView.offsetY : view.offsetY,
        }
        canvas.setPointerCapture(event.pointerId)
        return
      }

      const { screenX, screenY, worldX, worldY } = syncHover(event)

      // ── 布局空间：选择/移动/缩放视口（模型几何只读） ──────────
      if (space !== 'model') {
        const layout = activeLayout()
        if (layout === null) return
        const [paperX, paperY] = screenToPaper(screenX, screenY)
        const hit = viewportAt(layout, paperX, paperY)
        if (hit === null) {
          selectedViewportId = null
          refresh()
          return
        }
        selectedViewportId = hit.id
        // 右下角 8px 是缩放把柄；其余区域拖动=移动视口。
        const [handleX, handleY] = paperToScreen(hit.x + hit.width, hit.y)
        const nearHandle = Math.abs(screenX - handleX) <= 8 && Math.abs(screenY - handleY) <= 8
        drag = nearHandle
          ? {
              mode: 'viewport-resize',
              id: hit.id,
              startX: screenX,
              startY: screenY,
              originWidth: hit.width,
              originHeight: hit.height,
            }
          : {
              mode: 'viewport-move',
              id: hit.id,
              startX: screenX,
              startY: screenY,
              originX: hit.x,
              originY: hit.y,
            }
        canvas.setPointerCapture(event.pointerId)
        refresh()
        return
      }

      // 点击-点击框选：第二次左键完成（即使落点在图元上，也按对角点解释）
      if ((tool === 'select' || modifySession?.awaitingSelection) && boxAnchor !== null) {
        finishBoxSelection(screenX, screenY)
        return
      }

      if (modifySession !== null) {
        if (modifySession.awaitingSelection) {
          const hitId = editor.hitTest(worldX, worldY, 8 / view.scale)
          if (hitId !== null) {
            applyModifyResult(modifySession.clickPoint(worldX, worldY))
            return
          }
          const [anchorWorldX, anchorWorldY] = toWorld(screenX, screenY)
          boxAnchor = {
            startX: screenX,
            startY: screenY,
            startWorldX: anchorWorldX,
            startWorldY: anchorWorldY,
            additive: event.shiftKey,
          }
          selectionBox = rectFromPoints(anchorWorldX, anchorWorldY, anchorWorldX, anchorWorldY)
          selectionCrossing = false
          refreshPrompt()
          draw()
          return
        }
        applyModifyResult(modifySession.clickPoint(worldX, worldY))
        return
      }

      // 字高/旋转角/文字内容阶段只在命令栏完成，画布点击不能把点塞回会话。
      if (pendingText !== null) {
        const step = pendingText.step
        emitMessage(
          'hint',
          step === 'height'
            ? t("cad.viewport.please-enter-the-text-height-in-the-command-bar")
            : step === 'angle'
              ? t("cad.viewport.please-enter-the-rotation-angle-in-the-command-b")
              : t("cad.viewport.please-enter-text-in-the-command-bar-esc-to-canc"),
        )
        refresh()
        return
      }

      // 指针型命令（修剪/延伸）：点一次执行一次
      const pointerEntry = COMMANDS[`tool:${tool}`]
      if (pointerEntry !== undefined && pointerEntry.kind === 'pointer') {
        runRegistered(`tool:${tool}`, { x: worldX, y: worldY })
        return
      }

      if (tool !== 'select' && session !== null) {
        if (session.segmentPick === true) {
          pickDimensionSegment(worldX, worldY)
          return
        }
        commit(session.click(worldX, worldY))
        refresh()
        return
      }

      // 夹点优先于普通选择：点中夹点就开始拉伸
      if (tool === 'select' && !event.shiftKey && drag === null) {
        const grip = gripsAt(worldX, worldY)
        if (grip !== null) {
          drag = {
            mode: 'grip',
            grip,
            snapshot: editor.selectedEntities().map((entity) => ({
              id: entity.id,
              points: [...entity.points],
              ...(entity.alignmentPoint === undefined
                ? {}
                : { alignmentPoint: [...entity.alignmentPoint] }),
            })),
            startX: screenX,
            startY: screenY,
            startWorldX: worldX,
            startWorldY: worldY,
            endWorldX: worldX,
            endWorldY: worldY,
            moved: false,
          }
          canvas.setPointerCapture(event.pointerId)
          refresh()
          return
        }
      }

      const tolerance = 8 / view.scale
      const hitId = editor.hitTest(worldX, worldY, tolerance)
      if (hitId !== null) {
        if (event.shiftKey) {
          // Shift + 点：已选中就移出选择集；未选中则加进来
          if (editor.selection.has(hitId)) {
            editor.removeSelection([hitId])
            refresh()
            return
          }
          editor.select(hitId, true)
        } else if (!editor.selection.has(hitId)) {
          editor.select(hitId, false)
        }
        drag = {
          mode: 'move',
          startX: screenX,
          startY: screenY,
          snapshot: editor.entities
            .filter((entity) => editor.selection.has(entity.id))
            .map((entity) => ({
              id: entity.id,
              points: [...entity.points],
              ...(entity.alignmentPoint === undefined
                ? {}
                : { alignmentPoint: [...entity.alignmentPoint] }),
            })),
          moved: false,
        }
        canvas.setPointerCapture(event.pointerId)
        refresh()
        return
      }

      // 空白处第一次左键 = 记录框选起点（AutoCAD 点击-点击，不靠拖拽完成）。
      //
      // 起点用**未捕捉**的世界坐标：对象捕捉是绘图/夹点用的，框选对角点不该
      // 被图元端点吸走。Shift 在这里记成"加选/移除"模式，第二次点击才生效。
      const [anchorWorldX, anchorWorldY] = toWorld(screenX, screenY)
      boxAnchor = {
        startX: screenX,
        startY: screenY,
        startWorldX: anchorWorldX,
        startWorldY: anchorWorldY,
        additive: event.shiftKey,
      }
      selectionBox = rectFromPoints(anchorWorldX, anchorWorldY, anchorWorldX, anchorWorldY)
      selectionCrossing = false
      // 上一条 flash 提示（例如"窗口选择 · 选中 N 个"）会让状态栏看不到
      // "指定对角点"：开始框选时先把覆盖文案让出来。
      statusOverride = null
      clearTimeout(statusTimer)
      // 不 setPointerCapture：这一路不是拖拽；指针移动只更新橡皮筋。
      refreshPrompt()
      draw()
    }

    const onPointerMove = (event) => {
      const { screenX, screenY } = syncHover(event)

      // 点击-点击框选待定：移动只更新橡皮筋（方向决定蓝/绿），不完成选择。
      // `drag === null` 让中键平移优先：平移期间不把 pan 位移当成对角点。
      if (boxAnchor !== null && drag === null) {
        const [worldX, worldY] = toWorld(screenX, screenY)
        selectionBox = rectFromPoints(
          boxAnchor.startWorldX,
          boxAnchor.startWorldY,
          worldX,
          worldY,
        )
        selectionCrossing = selectionMode(boxAnchor.startWorldX, worldX) === 'crossing'
        draw()
        return
      }

      if (drag === null) {
        draw()
        return
      }
      if (drag.mode === 'pan') {
        if (space === 'model') {
          view.offsetX = drag.originX + (screenX - drag.startX)
          view.offsetY = drag.originY - (screenY - drag.startY)
        } else {
          layoutView.offsetX = drag.originX + (screenX - drag.startX)
          layoutView.offsetY = drag.originY - (screenY - drag.startY)
        }
        draw()
        return
      }
      if (drag.mode === 'viewport-move' || drag.mode === 'viewport-resize') {
        const layout = activeLayout()
        if (layout === null) return
        const dx = (screenX - drag.startX) / layoutView.scale
        const dy = -(screenY - drag.startY) / layoutView.scale
        const patch =
          drag.mode === 'viewport-move'
            ? { x: drag.originX + dx, y: drag.originY + dy }
            : { width: drag.originWidth + dx, height: drag.originHeight + dy }
        const updated = updateLayoutViewport(layout, drag.id, patch)
        if (updated !== null) {
          layouts = layouts.map((page) => (page.id === updated.id ? updated : page))
        }
        draw()
        return
      }
      if (drag.mode === 'grip') {
        if (Math.abs(screenX - drag.startX) + Math.abs(screenY - drag.startY) > 3) drag.moved = true
        drag.endWorldX = worldX
        drag.endWorldY = worldY
        const byId = new Map(editor.entities.map((entity) => [entity.id, entity]))
        for (const saved of drag.snapshot) {
          const entity = byId.get(saved.id)
          if (!entity) continue
          entity.points = [...saved.points]
          if (saved.alignmentPoint !== undefined) {
            entity.alignmentPoint = [...saved.alignmentPoint]
          }
        }
        for (const preview of editor.gripPreview(drag.grip, worldX, worldY)) {
          const entity = byId.get(preview.id)
          if (!entity) continue
          entity.points = [...preview.points]
          if (preview.alignmentPoint !== undefined) {
            entity.alignmentPoint = [...preview.alignmentPoint]
          }
        }
        draw()
        return
      }

      const dx = (screenX - drag.startX) / view.scale
      const dy = -(screenY - drag.startY) / view.scale
      if (Math.abs(screenX - drag.startX) + Math.abs(screenY - drag.startY) > 3) drag.moved = true
      if (!drag.moved) return
      const byId = new Map(editor.entities.map((entity) => [entity.id, entity]))
      for (const saved of drag.snapshot) {
        const entity = byId.get(saved.id)
        if (!entity) continue
        // 以快照为基准做平移：拖动过程中实体可能已被上一帧改过，不能叠加。
        const base = {
          ...entity,
          points: saved.points,
          ...(saved.alignmentPoint === undefined
            ? {}
            : { alignmentPoint: saved.alignmentPoint }),
        }
        const translated = translateEntity(base, dx, dy)
        entity.points = [...translated.points]
        if (translated.alignmentPoint !== undefined) {
          entity.alignmentPoint = [...translated.alignmentPoint]
        }
      }
      draw()
    }

    const onPointerUp = (event) => {
      if (canvas.hasPointerCapture(event.pointerId)) canvas.releasePointerCapture(event.pointerId)
      if (drag === null) return

      // 布局视口的拖动/缩放已经在 pointermove 里落到模型；这里只收尾。
      if (drag.mode === 'viewport-move' || drag.mode === 'viewport-resize') {
        drag = null
        refresh()
        return
      }

      if (drag.mode === 'grip') {
        const grip = drag.grip
        const moved = drag.moved
        const worldX = drag.endWorldX
        const worldY = drag.endWorldY
        const byId = new Map(editor.entities.map((entity) => [entity.id, entity]))
        for (const saved of drag.snapshot) {
          const entity = byId.get(saved.id)
          if (!entity) continue
          entity.points = [...saved.points]
          if (saved.alignmentPoint !== undefined) {
            entity.alignmentPoint = [...saved.alignmentPoint]
          }
        }
        drag = null
        hoverGrip = null
        if (moved) {
          const changed = editor.stretchGrip(grip, worldX, worldY)
          flashStatus(changed > 0 ? t("cad.viewport.grip-extrude-p0-entities", { p0: String(changed) }) : t("cad.viewport.grips-do-not-produce-valid-geometry"))
        }
        refresh()
        return
      }

      if (drag.mode === 'move' && drag.moved) {
        const byId = new Map(editor.entities.map((entity) => [entity.id, entity]))
        const preview = drag.snapshot.map((saved) => ({
          saved,
          current: [...(byId.get(saved.id)?.points ?? saved.points)],
        }))
        for (const saved of drag.snapshot) {
          const entity = byId.get(saved.id)
          if (!entity) continue
          entity.points = [...saved.points]
          if (saved.alignmentPoint !== undefined) {
            entity.alignmentPoint = [...saved.alignmentPoint]
          }
        }
        const first = preview[0]
        if (first) {
          let dx = first.current[0] - first.saved.points[0]
          let dy = first.current[1] - first.saved.points[1]
          // 正交：拖动时只保留位移较大的那个方向（AutoCAD 行为）
          if (orthoEnabled) {
            if (Math.abs(dx) >= Math.abs(dy)) dy = 0
            else dx = 0
          }
          editor.moveSelected(dx, dy)
        }
      }
      drag = null
      refresh()
    }

    const onDoubleClick = () => {
      if (modifySession !== null) {
        applyModifyResult(modifySession.finish())
        return
      }
      if (session !== null && session.started) {
        commit(session.finish())
        refresh()
      }
    }

    const onWheel = (event) => {
      event.preventDefault()
      const { screenX, screenY } = localPoint(event)
      // 滚轮也要跟手：缩放时光标位置不变，但十字线不能停在旧位置。
      updateCursor(screenX, screenY)
      const factor = event.deltaY < 0 ? 1.12 : 1 / 1.12
      if (space !== 'model') {
        // 纸面缩放：保持光标下的纸面点不动。
        const [paperX, paperY] = screenToPaper(screenX, screenY)
        const nextScale = Math.max(layoutView.scale * factor, 0.02)
        const page = activeLayout()?.page ?? DEFAULT_PAGE
        layoutView.scale = nextScale
        layoutView.offsetX =
          screenX - width() / 2 - (paperX - page.width / 2) * nextScale
        layoutView.offsetY =
          screenY - height() / 2 + (paperY - page.height / 2) * nextScale
        draw()
        return
      }
      const px = screenX - width() / 2
      const py = screenY - height() / 2
      const worldX = (px - view.offsetX) / view.scale
      const worldY = (-py - view.offsetY) / view.scale
      const nextScale = view.scale * factor
      view.offsetX = px - worldX * nextScale
      view.offsetY = -py - worldY * nextScale
      view.scale = nextScale
      draw()
    }

    const onContextMenu = (event) => event.preventDefault()

    // ── 键盘 ──────────────────────────────────────────────────
    const onKeyDown = (event) => {
      const tag = document.activeElement?.tagName
      if (tag === 'INPUT' || tag === 'SELECT' || tag === 'TEXTAREA' || event.target?.isContentEditable) {
        return
      }

      // AutoCAD 的功能键：F3 捕捉、F7 栅格、F8 正交
      if (event.key === 'F3') {
        event.preventDefault()
        handleCommand('cmd:osnap')
        return
      }
      if (event.key === 'F7') {
        event.preventDefault()
        handleCommand('cmd:grid')
        return
      }
      if (event.key === 'F8') {
        event.preventDefault()
        handleCommand('cmd:ortho')
        return
      }

      if (event.key === 'Escape') {
        if (drag !== null && drag.mode === 'grip') {
          // 拖动中按 Esc：还原几何
          const byId = new Map(editor.entities.map((entity) => [entity.id, entity]))
          for (const saved of drag.snapshot) {
            const entity = byId.get(saved.id)
            if (entity) entity.points = [...saved.points]
          }
          drag = null
          hoverGrip = null
          refresh()
          return
        }
        if (drag !== null && (drag.mode === 'viewport-move' || drag.mode === 'viewport-resize')) {
          drag = null
          refresh()
          return
        }
        // 框选待定：Esc 只取消框选（保留已有选择集，与 AutoCAD 一致）。
        if (boxAnchor !== null) {
          cancelBoxSelection()
          return
        }
        // 第一次 Esc 取消当前命令，再按一次清空选择（AutoCAD 习惯）
        if (pendingText !== null || tool !== 'select' || session !== null || modifySession !== null) {
          cancelCommand()
        } else if (space !== 'model' && selectedViewportId !== null) {
          cancelCommand()
        } else {
          editor.clearSelection()
          refresh()
        }
        return
      }

      if (event.key === 'Enter' || event.key === ' ') {
        // 等文字内容时 Enter 不结束命令：内容由命令栏输入并回车提交；
        // 字高/旋转角阶段 Enter 接受默认值（与命令栏空回车一致）。
        if (pendingText !== null) {
          event.preventDefault()
          if (pendingText.step === 'height' || pendingText.step === 'angle') {
            acceptAnnotationDefault()
          }
          return
        }
        // 框选待定：Enter 用当前指针位置完成框选（可选快捷键，不必再点一次）。
        if (boxAnchor !== null) {
          event.preventDefault()
          finishBoxSelection(hover.x, hover.y)
          return
        }
        if (space === 'model' && modifySession !== null) {
          event.preventDefault()
          applyModifyResult(modifySession.finish())
          return
        }
        if (space === 'model' && session !== null && session.started) {
          event.preventDefault()
          commit(session.finish())
          refresh()
          return
        }
        // 标注初始提示：Enter 切换「点选单条线段」模式。
        if (space === 'model' && session !== null && !session.started && toggleSegmentPickMode()) {
          event.preventDefault()
          return
        }
        // 空闲时 Enter / 空格重复上一个命令（AutoCAD 习惯）
        if (lastCommand !== null) {
          event.preventDefault()
          emitMessage('echo', t("cad.viewport.command-p0", { p0: String(COMMANDS[lastCommand]?.label ?? lastCommand) }))
          handleCommand(lastCommand)
        }
        return
      }

      if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === 'a') {
        event.preventDefault()
        editor.setSelection(editor.visibleEntities().map((entity) => entity.id))
        refresh()
        return
      }
      if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === 's') {
        event.preventDefault()
        void runImmediate('cmd:fileSave')
        return
      }
      if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === 'c') {
        event.preventDefault()
        clipboardCopy()
        refresh()
        return
      }
      if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === 'x') {
        event.preventDefault()
        clipboardCut()
        refresh()
        return
      }
      if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === 'v') {
        event.preventDefault()
        clipboardPaste()
        refresh()
        return
      }
      if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === 'z') {
        event.preventDefault()
        if (event.shiftKey) editor.redo()
        else editor.undo()
        refresh()
        return
      }
      if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === 'y') {
        event.preventDefault()
        editor.redo()
        refresh()
        return
      }
      if (event.key === 'Delete' || event.key === 'Backspace') {
        // 布局空间：Delete 删除选中的视口（AutoCAD 的 ERASE 对纸面对象同义）。
        if (space !== 'model') {
          if (selectedViewportId === null) return
          event.preventDefault()
          deleteViewportById(selectedViewportId)
          return
        }
        if (event.key === 'Backspace' && session !== null && session.started) {
          event.preventDefault()
          backspaceCommand()
          return
        }
        if (editor.selection.size === 0) return
        event.preventDefault()
        if (editor.deleteSelected() > 0) refresh()
        return
      }
      // 视口里敲普通字符 = 键盘唤起命令栏（AutoCAD 习惯）：交给底部 dock 的
      // 命令标签，由它切标签 + 聚焦输入框。带修饰键的组合留给快捷键。
      if (
        !event.ctrlKey &&
        !event.metaKey &&
        !event.altKey &&
        typeof event.key === 'string' &&
        event.key.length === 1 &&
        event.key !== ' '
      ) {
        try {
          window.dispatchEvent(new CustomEvent('bio:draft-typing', { detail: { text: event.key } }))
          event.preventDefault()
        } catch {
          // 无 CustomEvent：退化为不抢键
        }
      }
    }
    // 十字光标：进入/离开画布时显示/隐藏覆盖层（点击仍落在 canvas 上）。
    const onPointerEnter = (event) => {
      // 与移动同一口径：同时更新 hover，动态输入气泡进入画布就能显示当前长度/角度。
      syncHover(event)
    }
    const onPointerLeave = () => hideCursor()

    /** 命令坞输入变化：只更新动态输入回显，不参与命令解析/提交。 */
    const onCommandInput = (event) => {
      const detail = event?.detail
      if (detail === null || typeof detail !== 'object') return
      if (detail.providerId !== CAD_COMMAND_PROVIDER_ID) return
      draftCommandInput = typeof detail.text === 'string' ? detail.text : ''
      refreshDynamicInput()
    }

    window.addEventListener('keydown', onKeyDown)
    window.addEventListener(COMMAND_INPUT_EVENT, onCommandInput)

    canvas.addEventListener('pointerdown', onPointerDown)
    canvas.addEventListener('pointermove', onPointerMove)
    canvas.addEventListener('pointerup', onPointerUp)
    canvas.addEventListener('pointerenter', onPointerEnter)
    canvas.addEventListener('pointerleave', onPointerLeave)
    canvas.addEventListener('dblclick', onDoubleClick)
    canvas.addEventListener('wheel', onWheel, { passive: false })
    canvas.addEventListener('contextmenu', onContextMenu)

    const observer = new ResizeObserver(() => {
      resizeBackingStores()
      draw()
    })
    observer.observe(area)

    // 跨屏拖动 / 系统缩放会改 devicePixelRatio，但元素 CSS 尺寸不变：
    // ResizeObserver 不触发，必须再听一次 window resize 才保持 1px 线清晰。
    const onWindowResize = () => {
      resizeBackingStores()
      draw()
    }
    window.addEventListener('resize', onWindowResize)

    const unsubscribe = editor.subscribe(() => refresh())

    /** 导出当前图元到 DXF（经服务端）。 */
    async function exportDxf() {
      try {
        const response = await fetch('/api/draft/save', {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify(drawingPayload()),
        })
        const payload = await response.json()
        if (!response.ok) throw new Error(payload.error ?? t("cad.viewport.export-failed-http-p0", { p0: String(response.status) }))
        const binary = atob(payload.data)
        const bytes = new Uint8Array(binary.length)
        for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i)
        const blob = new Blob([bytes], { type: 'application/dxf' })
        const link = document.createElement('a')
        link.href = URL.createObjectURL(blob)
        link.download = 'bio-export.dxf'
        link.click()
        setTimeout(() => URL.revokeObjectURL(link.href), 1000)
        return ok(t("cad.viewport.p0-bytes-exported", { p0: String(payload.bytes) }))
      } catch (failure) {
        return noChange(t("cad.viewport.export-failed-p0", { p0: String(failure.message) }))
      }
    }

    /** 导出布局：把当前图纸（含 LAYOUT/VIEWPORT）写成 DXF 并下载。 */
    async function exportLayout() {
      const layout = activeLayout() ?? layouts[0] ?? null
      if (layout === null) return { ok: false, message: t("cad.viewport.there-is-no-layout-yet-first-click-the-on-the-la") }
      resolveAutoFit(layout)
      try {
        const response = await fetch('/api/draft/save', {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify(drawingPayload()),
        })
        const payload = await response.json()
        if (!response.ok) throw new Error(payload.error ?? t("cad.viewport.failed-to-export-layout-http-p0", { p0: String(response.status) }))
        const binary = atob(payload.data)
        const bytes = new Uint8Array(binary.length)
        for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i)
        const blob = new Blob([bytes], { type: 'application/dxf' })
        const link = document.createElement('a')
        link.href = URL.createObjectURL(blob)
        const safe = layout.name.replace(/[\\/:*?"<>|]+/g, '-')
        link.download = `layout-${safe || 'layout'}.dxf`
        link.click()
        setTimeout(() => URL.revokeObjectURL(link.href), 1000)
        return {
          ok: true,
          message: t("cad.viewport.exported-layout-p0-p1-viewports-p2-bytes", { p0: String(layout.name), p1: String(layout.viewports.length), p2: String(payload.bytes) }),
        }
      } catch (failure) {
        return { ok: false, message: t("cad.viewport.failed-to-export-layout-p0", { p0: String(failure.message) }) }
      }
    }

    /* ══════════════ P314：图层 / 布局 / 外部参照 / 剪贴板 / 编组 ══════════════ */

    /** 图层名去重收集：图纸自带 + 新建 + 图元实际用到（防止表里缺层）。 */
    function syncLayerNames() {
      const names = []
      const push = (name) => {
        if (typeof name === 'string' && name !== '' && !names.includes(name)) names.push(name)
      }
      push('0')
      for (const name of layerNames) push(name)
      for (const name of drawing?.layers ?? []) push(name)
      for (const entity of editor.entities) push(entity.layer)
      layerNames = names
    }

    /** 载入图纸后重建图层与当前层（当前层不存在时退回第一个非 0 层）。 */
    function initLayers() {
      layerNames = []
      syncLayerNames()
      if (!layerNames.includes(currentLayer)) {
        currentLayer = layerNames.find((name) => name !== '0') ?? '0'
      }
      editor.inkLayer = currentLayer
    }

    /** 图层面板/属性面板读的状态快照。 */
    function layerState() {
      syncLayerNames()
      const counts = new Map()
      for (const entity of editor.entities) {
        counts.set(entity.layer, (counts.get(entity.layer) ?? 0) + 1)
      }
      return {
        drawing,
        currentLayer,
        entityCount: editor.entities.length,
        layers: layerNames.map((name) => ({
          name,
          visible: !editor.hiddenLayers.has(name),
          current: name === currentLayer,
          color: layerColors.get(name) ?? '',
          count: counts.get(name) ?? 0,
        })),
      }
    }

    /** 名称合法性：空、过长、重名都拒绝并给可操作原因。 */
    function validateLayerName(name) {
      const trimmed = typeof name === 'string' ? name.trim() : ''
      if (trimmed === '') return { ok: false, message: t("cad.layers.layer-name-cannot-be-empty") }
      if (trimmed.length > 64) return { ok: false, message: t("cad.layers.layer-name-can-be-up-to-64-characters") }
      syncLayerNames()
      if (layerNames.includes(trimmed)) {
        return { ok: false, message: t("cad.viewport.layer-p0-already-exists", { p0: String(trimmed) }) }
      }
      return { ok: true, name: trimmed }
    }

    function createLayer(name) {
      const checked = validateLayerName(name)
      if (checked.ok !== true) return checked
      layerNames.push(checked.name)
      layerNames = [...new Set(layerNames)]
      currentLayer = checked.name
      editor.inkLayer = currentLayer
      emitMessage('info', t("cad.viewport.layer-p0-has-been-created-and-set-as-the-current", { p0: String(currentLayer) }))
      refresh()
      return { ok: true, message: t("cad.viewport.layer-p0-has-been-created-and-set-as-the-current", { p0: String(currentLayer) }) }
    }

    function setLayerVisible(name, visible) {
      syncLayerNames()
      if (!layerNames.includes(name)) return { ok: false, message: t("cad.viewport.layer-p0-does-not-exist", { p0: String(name) }) }
      if (visible === true) editor.hiddenLayers.delete(name)
      else editor.hiddenLayers.add(name)
      // 隐藏的层不参与选择/捕捉：清掉该层上的选中项，避免"看不见却能动"。
      if (visible !== true && editor.selection.size > 0) {
        const ids = editor.entities
          .filter((entity) => entity.layer === name && editor.selection.has(entity.id))
          .map((entity) => entity.id)
        if (ids.length > 0) editor.removeSelection(ids)
      }
      refresh()
      return { ok: true, message: t("cad.viewport.layer-p0-has-been-p1", { p0: String(name), p1: String(visible === true ? t("cad.viewport.show") : t("cad.viewport.hide")) }) }
    }

    function setCurrentLayer(name) {
      syncLayerNames()
      if (!layerNames.includes(name)) return { ok: false, message: t("cad.viewport.layer-p0-does-not-exist", { p0: String(name) }) }
      currentLayer = name
      editor.inkLayer = name
      emitMessage('info', t("cad.viewport.current-layer-p0", { p0: String(name) }))
      refresh()
      return { ok: true, message: t("cad.viewport.current-layer-p0", { p0: String(name) }) }
    }

    /**
     * P316：重命名图层（左栏行内编辑的唯一写入入口）。
     *
     * 图层名是图元归属的键：一次改名要同步图元、隐藏集合、当前层、显示色
     * 与图纸图层表。校验失败时**零写入**；成功返回 `{ok,message}`，调用方
     * 用 message 做原地提示。
     */
    function renameLayer(from, to) {
      syncLayerNames()
      const previous = typeof from === 'string' ? from.trim() : ''
      if (!layerNames.includes(previous)) {
        return { ok: false, message: t("cad.viewport.layer-p0-does-not-exist", { p0: String(previous) }) }
      }
      const next = typeof to === 'string' ? to.trim() : ''
      if (next === previous) return { ok: true, message: t("cad.viewport.the-layer-name-remains-unchanged-p0", { p0: String(previous) }) }
      const checked = validateLayerName(next)
      if (checked.ok !== true) return checked
      const named = checked.name
      layerNames = layerNames.map((name) => (name === previous ? named : name))
      for (const entity of editor.entities) {
        if (entity.layer === previous) entity.layer = named
      }
      if (editor.hiddenLayers.has(previous)) {
        editor.hiddenLayers.delete(previous)
        editor.hiddenLayers.add(named)
      }
      if (currentLayer === previous) {
        currentLayer = named
        editor.inkLayer = named
      }
      if (layerColors.has(previous)) {
        const color = layerColors.get(previous)
        layerColors.delete(previous)
        layerColors.set(named, color)
      }
      // P325：颜色是文档数据，改名必须同步颜色条目的图层名，否则保存后
      // 颜色会挂在旧名下（读回来就丢了）。
      if (drawing !== null && Array.isArray(drawing.layerColors)) {
        drawing.layerColors = drawing.layerColors.map((entry) =>
          entry.name === previous ? { ...entry, name: named } : entry,
        )
      }
      if (drawing !== null && Array.isArray(drawing.layers)) {
        drawing.layers = [...layerNames]
      }
      emitMessage('info', t("cad.viewport.layer-p0-has-been-renamed-p1", { p0: String(previous), p1: String(named) }))
      refresh()
      return { ok: true, message: t("cad.viewport.layer-p0-has-been-renamed-p1", { p0: String(previous), p1: String(named) }) }
    }

    /**
     * P325：设置图层颜色并写进文档。
     *
     * 以前只写会话级显示覆盖，保存/重开就丢；现在写 `drawing.layerColors`，
     * 保存时随 DXF 的图层表写出。用户从色板选的是自定义 RGB，因此清掉旧
     * 条目的 `aci`（索引色跟随 CAD 配色表，与这个 RGB 不是一回事）。
     */
    function setLayerColor(name, color) {
      syncLayerNames()
      if (!layerNames.includes(name)) return { ok: false, message: t("cad.viewport.layer-p0-does-not-exist", { p0: String(name) }) }
      const value = typeof color === 'string' ? color.trim().toLowerCase() : ''
      if (!/^#[0-9a-f]{6}$/.test(value)) {
        return { ok: false, message: t("cad.viewport.layer-color-requires-rrggbb-format") }
      }
      layerColors.set(name, value)
      if (drawing !== null) {
        const existing = Array.isArray(drawing.layerColors) ? drawing.layerColors : []
        const next = existing.filter((entry) => entry.name !== name)
        next.push({ name, rgb: value })
        drawing.layerColors = next
      }
      refresh()
      return { ok: true, message: t("cad.viewport.layer-p0-color-p1", { p0: String(name), p1: String(value) }) }
    }

    function setSelectedLayer(layer) {
      syncLayerNames()
      if (!layerNames.includes(layer)) return { ok: false, message: t("cad.viewport.layer-p0-does-not-exist", { p0: String(layer) }) }
      const result = editor.setLayerForSelected(layer)
      if (result.changed === true) {
        syncLayerNames()
        refresh()
        return { ok: true, message: t("cad.viewport.p0-entities-have-been-changed-to-layer-p1", { p0: String(result.touched), p1: String(layer) }) }
      }
      return { ok: false, message: result.reason ?? t("cad.commands.failed-to-change-layer") }
    }

    /** 显示/隐藏选中图元所在图层（未选中时：全部隐藏则全显，否则全隐）。 */
    function toggleSelectedLayers() {
      syncLayerNames()
      const selected = editor.selectedEntities()
      const targets =
        selected.length > 0
          ? [...new Set(selected.map((entity) => entity.layer))]
          : layerNames
      if (targets.length === 0) return { ok: false, message: t("cad.viewport.no-layers-to-toggle") }
      const allHidden = targets.every((name) => editor.hiddenLayers.has(name))
      for (const name of targets) {
        if (allHidden) editor.hiddenLayers.delete(name)
        else editor.hiddenLayers.add(name)
      }
      refresh()
      return {
        ok: true,
        message: t("cad.viewport.p0-layers-have-been-p1", { p0: String(targets.length), p1: String(allHidden ? t("cad.viewport.show") : t("cad.viewport.hide")) }),
      }
    }

    /* ── 布局 / 视口 / 空间 ─────────────────────────────────── */

    /** 模型图元的包围盒（布局视口 autoFit 与保存都用它）。 */
    const modelBounds = () => computeBBox()

    function resolveAutoFit(layout) {
      const bbox = modelBounds()
      layout.viewports = layout.viewports.map((viewport) =>
        viewport.autoFit === true ? fitViewportToBounds(layout, viewport, bbox) : viewport,
      )
    }

    /** 布局页整体适应窗口（纸面居中）。 */
    function fitLayoutView() {
      const layout = activeLayout()
      if (layout === null) return
      const padding = 0.88
      layoutView.scale = Math.min(
        (width() * padding) / layout.page.width,
        (height() * padding) / layout.page.height,
      )
      if (!(layoutView.scale > 0)) layoutView.scale = 1
      layoutView.offsetX = 0
      layoutView.offsetY = 0
    }

    /** 首次进入布局时补一个默认视口（AutoCAD 新建布局也自带一个）。 */
    function ensureViewport(layout) {
      if (layout.viewports.length === 0) {
        layout.viewports = [createLayoutViewport(layout)]
      }
      resolveAutoFit(layout)
      return layout
    }

    function enterSpace(id) {
      if (blockEdit !== null) {
        return {
          ok: false,
          message: t("cad.viewport.editing-block-p0-please-save-or-cancel-first-the", { p0: String(blockEdit.name) }),
        }
      }
      const layout = layouts.find((page) => page.id === id)
      if (layout === undefined) return { ok: false, message: t("cad.viewport.the-layout-does-not-exist-may-have-been-deleted") }
      ensureViewport(layout)
      space = layout.id
      selectedViewportId = null
      pendingText = null
      pending.id = null
      // 布局空间是视口选择，不是几何框选：丢掉模型空间的框选起点。
      boxAnchor = null
      selectionBox = null
      selectionCrossing = false
      session?.cancel()
      session = null
      tool = 'select'
      fitLayoutView()
      emitMessage('info', t("cad.viewport.switched-to-layout-p0", { p0: String(layout.name) }))
      refresh()
      return { ok: true, message: t("cad.viewport.switched-to-layout-p0", { p0: String(layout.name) }) }
    }

    function setSpaceTo(id) {
      if (id === 'model') {
        space = 'model'
        selectedViewportId = null
        layoutDrag = null
        pendingText = null
        boxAnchor = null
        selectionBox = null
        selectionCrossing = false
        fit()
        emitMessage('info', t("cad.viewport.switched-to-model-space"))
        refresh()
        return { ok: true, message: t("cad.viewport.switched-to-model-space") }
      }
      return enterSpace(id)
    }

    function toggleSpace() {
      if (space === 'model') {
        if (layouts.length === 0) {
          const created = createLayout(t("cad.tooltable.layout1"), DEFAULT_PAGE)
          layouts.push(created)
        }
        const target = layouts[0]
        return enterSpace(target.id)
      }
      return setSpaceTo('model')
    }

    function layoutSummary(layout) {
      return {
        id: layout.id,
        name: layout.name,
        page: { width: layout.page.width, height: layout.page.height },
        viewports: layout.viewports.map((viewport) => ({
          id: viewport.id,
          x: viewport.x,
          y: viewport.y,
          width: viewport.width,
          height: viewport.height,
          scale: viewport.scale,
          scaleLabel: viewportScaleLabel(viewport),
          autoFit: viewport.autoFit === true,
        })),
      }
    }

    function layoutState() {
      const layout = activeLayout()
      const selected =
        layout === null
          ? null
          : layout.viewports.find((viewport) => viewport.id === selectedViewportId) ?? null
      return {
        space,
        spaceName: layout?.name ?? t("cad.commands.model-space"),
        layouts: layouts.map(layoutSummary),
        layout: layout === null ? null : layoutSummary(layout),
        selectedViewport:
          selected === null
            ? null
            : {
                id: selected.id,
                x: selected.x,
                y: selected.y,
                width: selected.width,
                height: selected.height,
                scale: selected.scale,
                scaleLabel: viewportScaleLabel(selected),
              },
        scaleLabel: selected === null ? '—' : viewportScaleLabel(selected),
      }
    }

    function createLayoutPage(name) {
      const normalized = normalizeLayoutName(name) ?? t("cad.layouts.layoutp0", { p0: String(layouts.length + 1) })
      if (layouts.some((layout) => layout.name.toLowerCase() === normalized.toLowerCase())) {
        return { ok: false, message: t("cad.viewport.layout-p0-already-exists", { p0: String(normalized) }) }
      }
      const layout = createLayout(normalized, DEFAULT_PAGE)
      ensureViewport(layout)
      layouts.push(layout)
      const entered = enterSpace(layout.id)
      return entered.ok === true
        ? { ok: true, message: t("cad.viewport.new-layout-p0-has-been-created", { p0: String(layout.name) }) }
        : entered
    }

    function renameLayoutPage(id, name) {
      const layout = layouts.find((page) => page.id === id)
      if (layout === undefined) return { ok: false, message: t("cad.viewport.the-layout-does-not-exist-may-have-been-deleted") }
      const normalized = normalizeLayoutName(name)
      if (normalized === null) return { ok: false, message: t("cad.viewport.layout-name-cannot-be-empty") }
      if (
        layouts.some(
          (page) => page.id !== id && page.name.toLowerCase() === normalized.toLowerCase(),
        )
      ) {
        return { ok: false, message: t("cad.viewport.layout-p0-already-exists", { p0: String(normalized) }) }
      }
      layout.name = normalized
      refresh()
      return { ok: true, message: t("cad.viewport.layout-has-been-renamed-p0", { p0: String(normalized) }) }
    }

    function deleteLayoutPage(id) {
      const layout = layouts.find((page) => page.id === id)
      if (layout === undefined) return { ok: false, message: t("cad.viewport.the-layout-does-not-exist-may-have-been-deleted") }
      layouts = layouts.filter((page) => page.id !== id)
      if (space === id) {
        space = 'model'
        selectedViewportId = null
        fit()
      }
      // 布局不写盘（draft-rs 无 LAYOUT 表）：删除即不可恢复，说明白。
      emitMessage('hint', t("cad.viewport.layout-p0-has-been-deleted-the-layout-is-only-in", { p0: String(layout.name) }))
      refresh()
      return { ok: true, message: t("cad.viewport.layout-p0-deleted", { p0: String(layout.name) }) }
    }

    function createViewportForLayout() {
      const layout = activeLayout()
      if (layout === null) {
        return { ok: false, message: t("cad.viewport.please-switch-to-the-layout-space-first-status-b") }
      }
      const offset = (layout.viewports.length % 5) * 12
      const viewport = createLayoutViewport(layout, {
        x: 30 + offset,
        y: 30 + offset,
        width: Math.max(layout.page.width - 80 - offset, 40),
        height: Math.max(layout.page.height - 80 - offset, 40),
        autoFit: true,
      })
      layout.viewports = [...layout.viewports, viewport]
      resolveAutoFit(layout)
      selectedViewportId = viewport.id
      emitMessage('info', t("cad.viewport.viewport-p0-created", { p0: String(viewport.id) }))
      refresh()
      return { ok: true, message: t("cad.viewport.viewport-p0-created", { p0: String(viewport.id) }) }
    }

    function updateViewportById(id, patch) {
      const layout = activeLayout()
      if (layout === null) return { ok: false, message: t("cad.viewport.please-switch-to-the-layout-space-first") }
      const viewportId = id ?? selectedViewportId
      if (viewportId === null || viewportId === undefined) {
        return { ok: false, message: t("cad.viewport.please-select-a-viewport-in-the-layout-first") }
      }
      const changes = {}
      for (const key of ['x', 'y', 'width', 'height']) {
        if (patch[key] === undefined) continue
        const value = Number(patch[key])
        if (!Number.isFinite(value)) {
          return { ok: false, message: t("cad.viewport.p0-is-not-a-valid-number", { p0: String(key) }) }
        }
        changes[key] = value
      }
      if (patch.scaleText !== undefined) {
        const scale = parseViewportScale(String(patch.scaleText))
        if (scale === null) {
          return { ok: false, message: t("cad.viewport.invalid-scale-p0-please-enter-1-100-or-0-01", { p0: String(patch.scaleText) }) }
        }
        changes.scale = scale
        changes.autoFit = false
      }
      const updated = updateLayoutViewport(layout, viewportId, changes)
      if (updated === null) return { ok: false, message: t("cad.viewport.viewport-p0-does-not-exist", { p0: String(viewportId) }) }
      layouts = layouts.map((page) => (page.id === updated.id ? updated : page))
      selectedViewportId = viewportId
      refresh()
      return { ok: true, message: t("cad.viewport.viewport-updated-p0", { p0: String(viewportId) }) }
    }

    function deleteViewportById(id) {
      const layout = activeLayout()
      if (layout === null) return { ok: false, message: t("cad.viewport.please-switch-to-the-layout-space-first") }
      const viewportId = id ?? selectedViewportId
      if (viewportId === null || viewportId === undefined) {
        return { ok: false, message: t("cad.viewport.please-select-a-viewport-in-the-layout-first") }
      }
      const updated = removeLayoutViewport(layout, viewportId)
      if (updated === null) return { ok: false, message: t("cad.viewport.viewport-p0-does-not-exist", { p0: String(viewportId) }) }
      layouts = layouts.map((page) => (page.id === updated.id ? updated : page))
      if (selectedViewportId === viewportId) selectedViewportId = null
      refresh()
      return { ok: true, message: t("cad.viewport.viewport-p0-deleted", { p0: String(viewportId) }) }
    }

    function selectViewportById(id) {
      const layout = activeLayout()
      if (layout === null) return { ok: false, message: t("cad.viewport.please-switch-to-the-layout-space-first") }
      if (!layout.viewports.some((viewport) => viewport.id === id)) {
        return { ok: false, message: t("cad.viewport.viewport-p0-does-not-exist", { p0: String(id) }) }
      }
      selectedViewportId = id
      refresh()
      return { ok: true, message: t("cad.viewport.viewport-p0-selected", { p0: String(id) }) }
    }

    function fitSelectedViewport() {
      const layout = activeLayout()
      if (layout === null) return { ok: false, message: t("cad.viewport.please-switch-to-the-layout-space-first") }
      const viewportId = selectedViewportId
      if (viewportId === null) return { ok: false, message: t("cad.viewport.please-select-a-viewport-in-the-layout-first") }
      const viewport = layout.viewports.find((item) => item.id === viewportId)
      if (viewport === undefined) return { ok: false, message: t("cad.viewport.viewport-p0-does-not-exist", { p0: String(viewportId) }) }
      const fitted = fitViewportToBounds(layout, viewport, modelBounds())
      layout.viewports = layout.viewports.map((item) =>
        item.id === viewportId ? fitted : item,
      )
      refresh()
      return { ok: true, message: t("cad.viewport.viewport-p0-has-been-fited-to-model-extents", { p0: String(viewportId) }) }
    }

    /* ── 外部参照（真实文件引用） ─────────────────────────── */

    /**
     * 读外部参照。
     *
     * `options.layers` / `options.maxEntities` 与主图纸打开是同一套参数：
     * DWG 参照同样走 sidecar 默认 20 万实体兜底，`--layers` 可先只加载需要的层。
     */
    async function fetchXref(name, options = {}) {
      try {
        const body = { name }
        if (Array.isArray(options.layers) && options.layers.length > 0) {
          body.layers = options.layers
        }
        if (Number.isInteger(options.maxEntities)) body.maxEntities = options.maxEntities
        const response = await fetch('/api/draft/xref', {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify(body),
        })
        const payload = await response.json().catch(() => ({}))
        if (!response.ok) {
          return { ok: false, message: payload.error ?? t("cad.viewport.failed-to-read-xref-http-p0", { p0: String(response.status) }) }
        }
        return { ok: true, payload }
      } catch (failure) {
        return { ok: false, message: t("cad.viewport.failed-to-read-xref-p0", { p0: String(failure.message) }) }
      }
    }

    /** 把服务端返回的参照事实写进会话记录（格式/只读/截断/实体数）。 */
    function applyXrefPayload(ref, payload) {
      const format =
        payload.format === 'dwg' || payload.format === 'dxf' ? payload.format : ref.format
      ref.format = format ?? null
      ref.readOnly = payload.readOnly === true || format === 'dwg'
      ref.entities = Array.isArray(payload.entities) ? payload.entities : []
      ref.blocks = Array.isArray(payload.blocks) ? payload.blocks : []
      ref.layers = Array.isArray(payload.layers) ? payload.layers : []
      ref.mtime = payload.mtime ?? null
      ref.path = payload.path ?? ref.path
      ref.truncated = payload.truncated === true
      ref.totalEntities = Number.isInteger(payload.totalEntities)
        ? payload.totalEntities
        : ref.entities.length
      ref.emittedEntities = Number.isInteger(payload.emittedEntities)
        ? payload.emittedEntities
        : ref.entities.length
      ref.maxEntities = Number.isInteger(payload.maxEntities) ? payload.maxEntities : null
      ref.layersRequested = Array.isArray(payload.layersRequested)
        ? payload.layersRequested
        : (ref.layersRequested ?? [])
      ref.notice = typeof payload.notice === 'string' ? payload.notice : null
      ref.missing = false
      ref.visible = true
    }

    async function attachXref(name, options = {}) {
      const fetched = await fetchXref(name, options)
      if (fetched.ok !== true) return fetched
      const payload = fetched.payload
      const existing = xrefs.find((ref) => ref.path === payload.path)
      if (existing !== undefined) {
        return { ok: false, message: t("cad.viewport.the-external-reference-p0-is-already-attached", { p0: String(name) }) }
      }
      const format = draftFileFormat(payload.name ?? name)
      const ref = {
        id: `xref-${++xrefSequence}`,
        name: payload.name ?? name,
        path: payload.path,
        entities: [],
        blocks: [],
        layers: [],
        mtime: null,
        missing: false,
        visible: true,
        format,
        readOnly: format === 'dwg',
        truncated: false,
        totalEntities: null,
        emittedEntities: null,
        maxEntities: null,
        layersRequested: [],
        notice: null,
      }
      applyXrefPayload(ref, payload)
      xrefs.push(ref)
      const summary = t("cad.viewport.p0-entitiesp1", { p0: String(formatCount(ref.emittedEntities ?? ref.entities.length)), p1: String(ref.truncated ? t("cad.viewport.total-p0-truncated", { p0: String(formatCount(ref.totalEntities)) }) : '') })
      emitMessage(ref.truncated ? 'warn' : 'info', t("cad.viewport.attached-xref-p0-p1", { p0: String(name), p1: String(summary) }))
      refresh()
      return {
        ok: true,
        message: t("cad.viewport.attached-xref-p0-p1-p2", { p0: String(name), p1: String(summary), p2: String(payload.path) }),
      }
    }

    async function reloadXref(name) {
      const ref = xrefs.find((item) => item.name === name)
      if (ref === undefined) return { ok: false, message: t("cad.viewport.external-reference-p0-does-not-exist", { p0: String(name) }) }
      // 按当初的层过滤重载：否则截断后的参照重载会换一批实体，用户看到"东西变了"。
      const fetched = await fetchXref(
        name,
        Array.isArray(ref.layersRequested) && ref.layersRequested.length > 0
          ? { layers: ref.layersRequested }
          : {},
      )
      if (fetched.ok !== true) {
        // 缺失时保留记录并标 missing：用户可以在管理器里重新附着/修文件。
        ref.missing = true
        ref.visible = false
        refresh()
        return {
          ok: false,
          message: t("cad.viewport.p0-file-p1-please-confirm-that-the-file-has-not", { p0: String(fetched.message), p1: String(ref.path ?? name) }),
        }
      }
      applyXrefPayload(ref, fetched.payload)
      const summary = t("cad.viewport.p0-entitiesp1", { p0: String(formatCount(ref.emittedEntities ?? ref.entities.length)), p1: String(ref.truncated ? t("cad.viewport.total-p0-truncated", { p0: String(formatCount(ref.totalEntities)) }) : '') })
      emitMessage(ref.truncated ? 'warn' : 'info', t("cad.viewport.overloaded-xref-p0-p1", { p0: String(name), p1: String(summary) }))
      refresh()
      return { ok: true, message: t("cad.viewport.overloaded-xref-p0-p1", { p0: String(name), p1: String(summary) }) }
    }

    async function reloadAllXrefs() {
      if (xrefs.length === 0) return { ok: false, message: t("cad.tooltable.no-external-references-yet") }
      const failures = []
      for (const ref of xrefs) {
        const result = await reloadXref(ref.name)
        if (result.ok !== true) failures.push(result.message)
      }
      if (failures.length > 0) return { ok: false, message: failures.join(t('cad.list.semicolon')) }
      return { ok: true, message: t("cad.dialogs.p0-xrefs-have-been-reloaded", { p0: String(xrefs.length) }) }
    }

    function setXrefVisible(name, visible) {
      const ref = xrefs.find((item) => item.name === name)
      if (ref === undefined) return { ok: false, message: t("cad.viewport.external-reference-p0-does-not-exist", { p0: String(name) }) }
      ref.visible = visible === true
      if (ref.visible) ref.missing = false
      refresh()
      return { ok: true, message: t("cad.viewport.the-external-reference-p0-has-been-p1", { p0: String(name), p1: String(ref.visible ? t("cad.dialogs.enable") : t("cad.dialogs.unload")) }) }
    }

    function setAllXrefsVisible(visible) {
      if (xrefs.length === 0) return { ok: false, message: t("cad.tooltable.no-external-references-yet") }
      for (const ref of xrefs) {
        ref.visible = visible === true
        if (ref.visible) ref.missing = false
      }
      refresh()
      return { ok: true, message: t("cad.viewport.p0-xrefs-have-been-p1", { p0: String(xrefs.length), p1: String(visible ? t("cad.dialogs.enable") : t("cad.dialogs.unload")) }) }
    }

    function detachXref(name) {
      const ref = xrefs.find((item) => item.name === name)
      if (ref === undefined) return { ok: false, message: t("cad.viewport.external-reference-p0-does-not-exist", { p0: String(name) }) }
      xrefs = xrefs.filter((item) => item.name !== name)
      refresh()
      return { ok: true, message: t("cad.viewport.external-reference-p0-removed", { p0: String(name) }) }
    }

    /** 绑定：把参照图元变成普通图元（一次撤销）。参照记录随即移除。 */
    function bindXref(name) {
      const ref = xrefs.find((item) => item.name === name)
      if (ref === undefined) return { ok: false, message: t("cad.viewport.external-reference-p0-does-not-exist", { p0: String(name) }) }
      if (ref.missing === true) {
        return { ok: false, message: t("cad.viewport.the-external-reference-p0-file-is-missing-and-ca", { p0: String(name) }) }
      }
      // 参照里的块插入展开成普通图元；其余图元保留全部字段（含标注/布局）。
      const inputs = []
      for (const entity of ref.entities) {
        if (entity.kind === 'insert') {
          inputs.push(...expandInsert(entity, ref.blocks ?? []))
          continue
        }
        inputs.push(entityPayload(entity))
      }
      const ids = editor.addEntities(inputs, t("cad.viewport.binding-reference-p0", { p0: String(ref.name) }))
      xrefs = xrefs.filter((item) => item.name !== name)
      emitMessage('info', t("cad.viewport.binded-external-reference-p0-p1-entities-become", { p0: String(name), p1: String(ids.length) }))
      refresh()
      return { ok: true, message: t("cad.viewport.bound-p0-p1-entities-can-now-be-edited-saved", { p0: String(name), p1: String(ids.length) }) }
    }

    function xrefSummaries() {
      return xrefs.map((ref) => ({
        id: ref.id,
        name: ref.name,
        path: ref.path,
        mtime: ref.mtime,
        missing: ref.missing === true,
        visible: ref.visible !== false,
        entityCount: ref.entities.length,
        // DWG 参照的格式/只读/截断事实（参照管理器与状态栏读它）。
        format: ref.format ?? draftFileFormat(ref.name),
        readOnly: ref.readOnly === true || ref.format === 'dwg',
        truncated: ref.truncated === true,
        totalEntities: ref.totalEntities ?? ref.entities.length,
        emittedEntities: ref.emittedEntities ?? ref.entities.length,
        maxEntities: ref.maxEntities ?? null,
        layersRequested: ref.layersRequested ?? [],
      }))
    }

    /** 渲染/捕捉用的参照图元：不可见或缺失的参照不参与。 */
    function xrefEntitiesForPick() {
      const out = []
      for (const ref of xrefs) {
        if (ref.visible !== true || ref.missing === true) continue
        for (const entity of ref.entities) {
          // 参照文件里的块插入也要看得见：按参照自带的块定义展开。
          if (entity.kind === 'insert') {
            for (const piece of expandInsert(entity, ref.blocks ?? [])) {
              out.push({ ...piece, xrefId: ref.id })
            }
            continue
          }
          out.push({ ...entity, xrefId: ref.id })
        }
      }
      return out
    }

    /* ── 剪贴板 ───────────────────────────────────────────── */

    // 剪贴板保留全部字段（P317 的 insert/dimension 带 blockName/dimType 等）。
    const toInputsOf = (entities) => entities.map(entityPayload)

    function clipboardCopy() {
      const selected = editor.selectedEntities()
      if (selected.length === 0) return { ok: false, message: t("cad.viewport.no-entity-selected") }
      clipboard = toInputsOf(selected)
      return { ok: true, message: t("cad.viewport.p0-entities-copied-to-clipboard", { p0: String(clipboard.length) }) }
    }

    function clipboardCut() {
      const selected = editor.selectedEntities()
      if (selected.length === 0) return { ok: false, message: t("cad.viewport.no-entity-selected") }
      clipboard = toInputsOf(selected)
      editor.deleteSelected()
      return { ok: true, message: t("cad.viewport.p0-entities-clipped", { p0: String(clipboard.length) }) }
    }

    /** 粘贴偏移：每次粘贴都再偏一点，连续粘贴不会完全重叠。 */
    const PASTE_STEP = 300
    let pasteCount = 0
    function clipboardPaste() {
      if (clipboard.length === 0) return { ok: false, message: t("cad.commands.clipboard-is-empty") }
      pasteCount += 1
      const offset = PASTE_STEP * pasteCount
      // 粘贴偏移：整条图元平移（文字的对齐点也要跟着走，否则居中文字会留在原处）。
      const inputs = clipboard.map((entity) =>
        translateEntity({ ...entity, points: entity.points }, offset, -offset),
      )
      const ids = editor.addEntities(inputs, t("cad.commands.paste"))
      editor.setSelection(ids)
      return { ok: true, message: t("cad.viewport.p0-entities-pasted-offset-p1", { p0: String(ids.length), p1: String(offset) }) }
    }

    /* ── 编组（DXF GROUP；随保存写出） ─────────────────────── */

    function groupSummaries() {
      return groups.map((group) => ({
        name: group.name,
        count: group.ids.filter((id) => editor.entities.some((entity) => entity.id === id)).length,
      }))
    }

    function createGroup(name) {
      const selected = editor.selection.size
      if (selected === 0) return { ok: false, message: t("cad.commands.please-select-the-entities-to-be-grouped-first") }
      const trimmed = typeof name === 'string' && name.trim() !== '' ? name.trim() : t("cad.commands.groupp0", { p0: String(++groupSequence) })
      if (groups.some((group) => group.name === trimmed)) {
        return { ok: false, message: t("cad.viewport.group-p0-already-exists", { p0: String(trimmed) }) }
      }
      groups.push({ name: trimmed, ids: [...editor.selection] })
      return { ok: true, message: t("cad.viewport.group-p0-created-p1-entities", { p0: String(trimmed), p1: String(selected) }) }
    }

    function selectGroup(name) {
      const group = groups.find((item) => item.name === name)
      if (group === undefined) return { ok: false, message: t("cad.viewport.group-p0-does-not-exist", { p0: String(name) }) }
      const known = new Set(editor.entities.map((entity) => entity.id))
      const ids = group.ids.filter((id) => known.has(id))
      editor.setSelection(ids)
      refresh()
      return { ok: true, message: t("cad.viewport.group-p0-selected-p1-entities", { p0: String(name), p1: String(ids.length) }) }
    }

    function ungroup(name) {
      const group = groups.find((item) => item.name === name)
      if (group === undefined) return { ok: false, message: t("cad.viewport.group-p0-does-not-exist", { p0: String(name) }) }
      groups = groups.filter((item) => item.name !== name)
      return { ok: true, message: t("cad.viewport.p0-has-been-ungrouped-the-entity-remains-unchang", { p0: String(name) }) }
    }

    /* ── 块（DXF BLOCK / INSERT / 炸开） ───────────────────── */

    /** 块清单（匿名块是标注/填充的产物，不给用户插入）。 */
    function blockSummaries() {
      return blocks
        .filter((block) => block.anonymous !== true && !block.name.startsWith('*'))
        .map((block) => ({
          name: block.name,
          entityCount: block.entities.length,
          description: block.description ?? '',
        }))
    }

    /**
     * 管理器用的完整清单（含匿名块与引用计数）。
     *
     * 块编辑期间以"被隔离起来的文档图元"计数，而不是当前编辑的块定义：
     * 否则对话框里的"插入次数"会突然变成 0，用户会以为数据丢了。
     */
    function blockRowsState() {
      const source = blockEdit === null ? editor.entities : blockEdit.documentEntities
      return buildBlockRows(blocks, source)
    }

    /** 小写化块名/组名（DXF 名字不区分大小写；显示仍用原文）。 */
    function lowerName(name) {
      return typeof name === 'string' ? name.toLowerCase() : ''
    }

    /**
     * "未加载的块"（2D-B）：来源是**真实引用**——顶层 INSERT + 已加载块定义
     * 里的嵌套 INSERT。块定义不在 `blocks` 里就是缺失；即使服务端没给块名
     * 清单也能列出名字（只是 `entityCount` 为 null）。不伪造几何、不静默丢插入。
     *
     * 结果带缓存：`commandState()` 会被状态栏/功能区高频调用，而 all 模式下
     * 扫描 3.5M 个块内图元很贵。缓存键是编辑器版本 + 块定义数 + 清单长度；
     * 任何编辑/撤销都会推进 `editor.version`，缓存自然失效。
     */
    let missingCache = { key: '', rows: [] }
    function getMissingBlocks() {
      const key = `${editor.version}:${blocks.length}:${loadInfo?.blockCatalog?.length ?? 0}:${loadInfo?.blocksMode ?? 'all'}`
      if (missingCache.key === key) return missingCache.rows
      const loaded = new Set(blocks.map((block) => lowerName(block?.name)))
      const catalog = new Map(
        (loadInfo?.blockCatalog ?? []).map((entry) => [lowerName(entry.name), entry]),
      )
      const uses = new Map()
      const noteUse = (entity, nested) => {
        if (entity === null || typeof entity !== 'object' || entity.kind !== 'insert') return
        const name = typeof entity.blockName === 'string' ? entity.blockName.trim() : ''
        if (name === '') return
        const key = lowerName(name)
        const entry = uses.get(key) ?? { name, insertCount: 0, nestedCount: 0 }
        if (nested) entry.nestedCount += 1
        else entry.insertCount += 1
        uses.set(key, entry)
      }
      for (const entity of editor.entities) noteUse(entity, false)
      // all 模式下块定义本来就整份加载，没必要为"嵌套引用"再扫 3.5M 个图元；
      // top-level/none 或有块被跳过时才需要知道块定义内部的引用。
      const scanNested =
        loadInfo?.blocksMode !== 'all' || (loadInfo?.blockEntitiesSkipped ?? 0) > 0
      if (scanNested) {
        for (const block of blocks) {
          for (const entity of block?.entities ?? []) noteUse(entity, true)
        }
      }
      const rows = []
      for (const [nameKey, use] of uses) {
        if (loaded.has(nameKey)) continue
        const meta = catalog.get(nameKey)
        rows.push({
          name: meta?.name ?? use.name,
          // 服务端清单才有图元数；旧服务端/独有块名给 null（界面显示"未知"）。
          entityCount: meta === undefined ? null : meta.entityCount,
          referenced: meta === undefined ? true : meta.referenced,
          insertCount: use.insertCount,
          nestedCount: use.nestedCount,
        })
      }
      rows.sort((left, right) => {
        const byInserts =
          right.insertCount + right.nestedCount - (left.insertCount + left.nestedCount)
        if (byInserts !== 0) return byInserts
        return left.name.localeCompare(right.name)
      })
      missingCache = { key, rows }
      return rows
    }

    /** 缓存失效后取最新缺失块（调用方拿到的是只读数组）。 */
    function refreshMissingBlocks() {
      missingBlocks = getMissingBlocks()
      return missingBlocks
    }

    /**
     * 从打开响应里生成编组导入报告：名字冲突 / 悬空句柄 / 空组都如实计数。
     *
     * 服务端给的是**原始**编组行（sidecar 句柄形式）的统计；这里再做一次
     * 客户端视角的去重（同一份 groups 数组里同名组只保留第一个），两份合起来
     * 才是用户实际看到的"导入了几个组、坏了几个"。
     */
    function importGroupReport(rawGroups) {
      const source = loadInfo?.groupImport ?? null
      const seen = new Set()
      const duplicates = []
      const kept = []
      for (const group of rawGroups) {
        const key = lowerName(group?.name)
        if (key !== '' && seen.has(key)) {
          duplicates.push(group.name)
          continue
        }
        if (key !== '') seen.add(key)
        kept.push(group)
      }
      const empty = kept.filter((group) => group.ids.length === 0).length
      const total = source?.total ?? kept.length
      const unnamed = source?.unnamed ?? 0
      const dangling = source?.dangling ?? 0
      // 服务端也会报告重名；两边合并时按小写去重（同一组名只提示一次）。
      const duplicateNames = []
      const duplicateSeen = new Set()
      for (const name of [...(source?.duplicateNames ?? []), ...duplicates]) {
        const key = lowerName(name)
        if (duplicateSeen.has(key)) continue
        duplicateSeen.add(key)
        duplicateNames.push(name)
      }
      if (total === 0 && kept.length === 0 && duplicateNames.length === 0) return null
      return { total, imported: kept.length, empty, dangling, unnamed, duplicateNames, groups: kept }
    }

    /**
     * 编组/块导入的可读提示（命令栏；不弹阻塞对话框）。
     *
     * 只列"用户需要知道"的异常：缺块、悬空句柄、空组、重名。全部正常时返回 []。
     */
    function draftImportWarnings() {
      const warnings = []
      const importInfo = groupImport
      if (importInfo !== null) {
        if (importInfo.duplicateNames.length > 0) {
          const names = importInfo.duplicateNames.slice(0, 5).join(t('cad.list.separator'))
          warnings.push(
            t("cad.viewport.group-name-conflict-p0p1", { p0: String(names), p1: String(importInfo.duplicateNames.length > 5 ? '…' : '') }) +
              t("cad.viewport.dxf-group-names-are-not-case-sensitive-only-the"),
          )
        }
        if (importInfo.dangling > 0) {
          warnings.push(
            t("cad.viewport.p0-group-members-cannot-be-found-in-the-top-leve", { p0: String(importInfo.dangling) }),
          )
        }
        if (importInfo.empty > 0) {
          warnings.push(t("cad.viewport.p0-groups-have-no-members-to-display-groups-rema", { p0: String(importInfo.empty) }))
        }
      }
      const missing = getMissingBlocks()
      if (missing.length > 0) {
        warnings.push(
          t("cad.viewport.p0-blocks-are-not-loaded-they-can-be-loaded-on-d", { p0: String(missing.length) }),
        )
      }
      return warnings
    }

    /** 块管理操作在块编辑期间一律拒绝：块编辑是隔离上下文，先保存或取消。 */
    function blockEditBusy() {
      if (blockEdit === null) return null
      return {
        ok: false,
        message: t("cad.viewport.editing-block-p0-please-save-or-cancel-before-pe", { p0: String(blockEdit.name) }),
      }
    }

    /**
     * 按需加载块定义（2D-B）。
     *
     * top-level / none 打开后块定义不在文档里；用户点「加载」时 POST
     * `/api/draft/blocks`，把返回的定义合并进 `blocks`。整次加载是**一条撤销**
     * （块定义是文档级结构，和创建/删除块一样进撤销栈），撤销后插入的
     * preview/包围盒/拾取会随 `refresh()` 一起回到"缺失"状态。
     *
     * 失败不静默：网络/服务端错误原样返回，部分块名找不到也会进 message。
     */
    async function loadBlocks(names) {
      const busy = blockEditBusy()
      if (busy !== null) return busy
      const list = (Array.isArray(names) ? names : [names])
        .map((name) => (typeof name === 'string' ? name.trim() : ''))
        .filter((name) => name !== '')
      if (list.length === 0) return { ok: false, message: t("cad.viewport.no-block-name-specified-to-load") }
      if (currentFile === null || typeof currentFile.name !== 'string') {
        return {
          ok: false,
          message: t("cad.viewport.the-current-drawing-does-not-have-a-file-name-th"),
        }
      }
      let payload
      try {
        payload = await postJson('/api/draft/blocks', { name: currentFile.name, blocks: list })
      } catch (failure) {
        return { ok: false, message: t("cad.viewport.failed-to-load-block-p0", { p0: String(failure.message) }) }
      }
      const incoming = Array.isArray(payload?.blocks) ? payload.blocks : []
      const normalized = incoming
        .filter(
          (raw) =>
            raw !== null && typeof raw === 'object' && typeof raw.name === 'string' && raw.name !== '',
        )
        .map((raw) => ({
          name: raw.name,
          basePoint: Array.isArray(raw.basePoint) ? raw.basePoint : [0, 0, 0],
          ...(typeof raw.description === 'string' && raw.description !== ''
            ? { description: raw.description }
            : {}),
          ...(raw.anonymous === true ? { anonymous: true } : {}),
          entities: Array.isArray(raw.entities) ? raw.entities : [],
        }))
      if (normalized.length === 0) {
        return { ok: false, message: payload?.error ?? t("cad.viewport.the-server-does-not-return-a-block-definition") }
      }
      editor.transaction(t("cad.viewport.load-block-definitions-p0", { p0: String(normalized.length) }), () => {
        const previous = blocks.slice()
        for (const block of normalized) {
          const index = blocks.findIndex(
            (candidate) => lowerName(candidate.name) === lowerName(block.name),
          )
          if (index >= 0) blocks[index] = block
          else blocks.push(block)
        }
        return () => {
          blocks = previous
        }
      })
      // 合并后重算缺块（撤销时 editor.version 会再变，缓存随之失效）。
      refreshMissingBlocks()
      refresh()
      const missing = Array.isArray(payload?.missing)
        ? payload.missing.filter((name) => typeof name === 'string')
        : []
      const loadedText = normalized.map((block) => block.name).join(t('cad.list.separator'))
      return {
        ok: true,
        message:
          t("cad.viewport.p0-block-definitions-loaded-p1", { p0: String(normalized.length), p1: String(loadedText) }) +
          (missing.length === 0 ? '' : t("cad.viewport.not-found-p0", { p0: String(missing.join(t('cad.list.separator'))) })),
        blocks: normalized,
        missing,
      }
    }

    /** 把选中图元定义成块，并用一个 INSERT 替换选中集。 */
    function createBlock(name) {
      const busy = blockEditBusy()
      if (busy !== null) return busy
      const selected = editor.selectedEntities()
      if (selected.length === 0) return { ok: false, message: t("cad.commands.please-select-the-entities-you-want-to-define-as") }
      const trimmed =
        typeof name === 'string' && name.trim() !== '' ? name.trim() : t("cad.commands.blockp0", { p0: String(blocks.length + 1) })
      if (trimmed.length > 64) return { ok: false, message: t("cad.viewport.block-name-can-be-up-to-64-characters") }
      if (blocks.some((block) => block.name.toLowerCase() === trimmed.toLowerCase())) {
        return { ok: false, message: t("cad.viewport.block-p0-already-exists", { p0: String(trimmed) }) }
      }
      // 插入基点取选中集的包围盒中心（不弹点：块创建不打断用户当前操作）。
      let minX = Infinity
      let minY = Infinity
      let maxX = -Infinity
      let maxY = -Infinity
      for (const entity of selected) {
        const bounds = entityBounds(entity)
        if (bounds === null) continue
        minX = Math.min(minX, bounds.minX)
        minY = Math.min(minY, bounds.minY)
        maxX = Math.max(maxX, bounds.maxX)
        maxY = Math.max(maxY, bounds.maxY)
      }
      const base = Number.isFinite(minX)
        ? [(minX + maxX) / 2, (minY + maxY) / 2]
        : [0, 0]
      blocks.push({
        name: trimmed,
        basePoint: [base[0], base[1], 0],
        entities: entitiesRelativeTo(selected, base).map(entityPayload),
      })
      // 选中集换成一个 INSERT：先删后插（各自一条撤销），与 AutoCAD 的
      // BLOCK 命令结果一致（定义 + 实例）。
      editor.deleteSelected()
      const ids = editor.addEntities(
        [
          {
            kind: 'insert',
            layer: currentLayer,
            blockName: trimmed,
            points: [base[0], base[1]],
            points3d: [base[0], base[1], 0],
          },
        ],
        t("cad.viewport.insert-block-p0", { p0: String(trimmed) }),
      )
      editor.setSelection(ids)
      refreshInsertPreviews()
      return {
        ok: true,
        message: t("cad.viewport.block-p0-p1-entities-created-and-inserted", { p0: String(trimmed), p1: String(blocks[blocks.length - 1].entities.length) }),
      }
    }

    /** 在指定点插入一个已定义的块。 */
    function insertBlock(name, x, y) {
      const busy = blockEditBusy()
      if (busy !== null) return busy
      const block = findBlock(blocks, name)
      if (block === null) {
        const available = blockSummaries().map((item) => item.name)
        return {
          ok: false,
          message:
            available.length === 0
              ? t("cad.viewport.block-p0-does-not-exist-there-is-no-block-defini", { p0: String(name) })
              : t("cad.viewport.block-p0-does-not-exist-existing-p1", { p0: String(name), p1: String(available.join(t('cad.list.separator'))) }),
        }
      }
      const ids = editor.addEntities(
        [
          {
            kind: 'insert',
            layer: currentLayer,
            blockName: block.name,
            points: [x, y],
            points3d: [x, y, 0],
          },
        ],
        t("cad.viewport.insert-block-p0", { p0: String(block.name) }),
      )
      editor.setSelection(ids)
      refreshInsertPreviews()
      return { ok: true, message: t("cad.viewport.block-p0-inserted-p1-instances", { p0: String(block.name), p1: String(ids.length) }) }
    }

    /**
     * 从管理器插入：落在当前视图中心。
     *
     * 管理器里没有"点一下画布"的步骤，给一个可见的默认位置比弹坐标输入更
     * 贴近工具栏习惯；插入后选中该实例，用户可以立即拖动/改属性。
     */
    function insertBlockAtViewCenter(name) {
      const busy = blockEditBusy()
      if (busy !== null) return busy
      const x = view.scale > 0 ? -view.offsetX / view.scale : 0
      const y = view.scale > 0 ? -view.offsetY / view.scale : 0
      return insertBlock(name, x, y)
    }

    /** 块定义被引用的全部 INSERT（顶层 + 其它块定义里的嵌套插入）。 */
    function insertEntitiesReferencing(name) {
      const found = []
      for (const entity of editor.entities) {
        if (entity.kind === 'insert' && entity.blockName === name) found.push(entity)
      }
      for (const block of blocks) {
        for (const entity of block.entities ?? []) {
          if (entity.kind === 'insert' && entity.blockName === name) found.push(entity)
        }
      }
      return found
    }

    /**
     * 重命名块定义，并把所有引用同步改名（顶层与嵌套；一次撤销）。
     *
     * DXF 块名不区分大小写，所以这里按小写判重；但保留用户输入的大小写。
     */
    function renameBlock(name, nextName) {
      const busy = blockEditBusy()
      if (busy !== null) return busy
      const block = findBlock(blocks, name)
      if (block === null) return { ok: false, message: t("cad.viewport.block-p0-does-not-exist", { p0: String(name) }) }
      const trimmed = typeof nextName === 'string' ? nextName.trim() : ''
      if (trimmed === '') return { ok: false, message: t("cad.viewport.block-name-cannot-be-empty") }
      if (trimmed.length > 64) return { ok: false, message: t("cad.viewport.block-name-can-be-up-to-64-characters") }
      if (trimmed === block.name) return { ok: false, message: t("cad.viewport.the-block-name-has-not-changed") }
      if (
        blocks.some(
          (candidate) =>
            candidate !== block && candidate.name.toLowerCase() === trimmed.toLowerCase(),
        )
      ) {
        return { ok: false, message: t("cad.viewport.block-p0-already-exists-block-names-are-not-case", { p0: String(trimmed) }) }
      }
      const references = insertEntitiesReferencing(block.name)
      const previous = references.map((entity) => [entity, entity.blockName])
      editor.transaction(t("cad.viewport.rename-block-p0", { p0: String(block.name) }), () => {
        block.name = trimmed
        for (const entity of references) entity.blockName = trimmed
        return () => {
          block.name = name
          for (const [entity, value] of previous) entity.blockName = value
        }
      })
      refresh()
      return {
        ok: true,
        message: t("cad.viewport.renamed-block-p0-to-p1-p2-refs-updated-simultane", { p0: String(name), p1: String(trimmed), p2: String(references.length) }),
      }
    }

    /** 删除块定义（仅未被任何插入引用时；一次撤销）。 */
    function deleteBlock(name) {
      const busy = blockEditBusy()
      if (busy !== null) return busy
      const block = findBlock(blocks, name)
      if (block === null) return { ok: false, message: t("cad.viewport.block-p0-does-not-exist", { p0: String(name) }) }
      const row = blockRowsState().find((item) => item.name === name)
      if (row !== undefined && row.referenced) {
        const parts = []
        if (row.insertCount > 0) parts.push(t("cad.viewport.p0-insert-instances", { p0: String(row.insertCount) }))
        if (row.nestedCount > 0) parts.push(t("cad.dialogs.nested-reference-at-p0", { p0: String(row.nestedCount) }))
        return {
          ok: false,
          message:
            t("cad.viewport.block-p0-is-still-referenced-p1-and-cannot-be-de", { p0: String(name), p1: String(parts.join(t('cad.list.separator')) || t("cad.viewport.reference-exists")) }) +
            t("cad.viewport.please-delete-explode-these-inserts-first-or-ren"),
        }
      }
      const index = blocks.indexOf(block)
      editor.transaction(t("cad.viewport.delete-block-p0", { p0: String(name) }), () => {
        blocks.splice(index, 1)
        return () => blocks.splice(index, 0, block)
      })
      refresh()
      return { ok: true, message: t("cad.viewport.block-p0-deleted-undoable", { p0: String(name) }) }
    }

    /**
     * 用当前选择重建块定义（redefine）。
     *
     * 基点沿用块定义原来的 `basePoint`，而不是新选择的包围盒中心：已有插入
     * 是按旧基点解释定义的，换基点会让它们在图上整体跳位。选中图元被替换成
     * 一个位于基点的新 INSERT（与「创建块」的结果一致），整件事一条撤销。
     */
    function redefineBlock(name) {
      const busy = blockEditBusy()
      if (busy !== null) return busy
      const block = findBlock(blocks, name)
      if (block === null) return { ok: false, message: t("cad.viewport.block-p0-does-not-exist", { p0: String(name) }) }
      const selected = editor.selectedEntities()
      if (selected.length === 0) {
        return { ok: false, message: t("cad.viewport.please-select-the-entity-you-want-to-define-as-a") }
      }
      const base = Array.isArray(block.basePoint) ? block.basePoint : [0, 0, 0]
      const definition = entitiesRelativeTo(selected, [base[0] ?? 0, base[1] ?? 0]).map(
        entityPayload,
      )
      const previousDefinition = block.entities
      const previousEntities = editor.entities
      const previousSelection = new Set(editor.selection)
      const removed = new Set(selected.map((entity) => entity.id))
      const insertId = editor.nextId++
      const insert = {
        id: insertId,
        kind: 'insert',
        layer: currentLayer,
        blockName: block.name,
        points: [base[0] ?? 0, base[1] ?? 0],
        points3d: [base[0] ?? 0, base[1] ?? 0, 0],
      }
      editor.transaction(t("cad.viewport.rebuild-block-p0", { p0: String(name) }), () => {
        block.entities = definition
        editor.entities = [...previousEntities.filter((entity) => !removed.has(entity.id)), insert]
        editor.selection = new Set([insertId])
        return () => {
          block.entities = previousDefinition
          editor.entities = previousEntities
          editor.selection = previousSelection
        }
      })
      refresh()
      return {
        ok: true,
        message: t("cad.viewport.block-p0-has-been-reconstructed-using-the-curren", { p0: String(name), p1: String(definition.length) }),
      }
    }

    /** 清理未被引用的匿名块（标注/填充产物；一次撤销）。 */
    function purgeAnonymousBlocks() {
      const busy = blockEditBusy()
      if (busy !== null) return busy
      const rows = blockRowsState()
      const purged = rows.filter((row) => row.anonymous && !row.referenced)
      if (purged.length === 0) {
        const referenced = rows.filter((row) => row.anonymous && row.referenced).length
        return {
          ok: false,
          message:
            referenced > 0
              ? t("cad.viewport.no-anonymous-blocks-to-clean-p0-anonymous-blocks", { p0: String(referenced) })
              : t("cad.viewport.there-are-no-anonymous-blocks-to-clean-there-are"),
        }
      }
      const names = new Set(purged.map((row) => row.name))
      const removed = blocks
        .map((block, index) => ({ block, index }))
        .filter((item) => names.has(item.block.name))
      editor.transaction(t("cad.viewport.clean-p0-anonymous-blocks", { p0: String(removed.length) }), () => {
        blocks = blocks.filter((block) => !names.has(block.name))
        return () => {
          const restored = [...blocks]
          for (const item of [...removed].sort((left, right) => left.index - right.index)) {
            restored.splice(item.index, 0, item.block)
          }
          blocks = restored
        }
      })
      refresh()
      return {
        ok: true,
        message: t("cad.viewport.p0-unreferenced-anonymous-blocks-cleaned-undoabl", { p0: String(removed.length) }),
      }
    }

    /** 选中某块的全部顶层插入（管理器「定位/选择所有插入」）。 */
    function selectBlockInserts(name) {
      const targets = editor.entities.filter(
        (entity) => entity.kind === 'insert' && entity.blockName === name,
      )
      if (targets.length === 0) {
        return { ok: false, message: t("cad.viewport.block-p0-has-no-instance-inserted-in-the-current", { p0: String(name) }) }
      }
      editor.setSelection(targets.map((entity) => entity.id))
      fitToEntities(targets)
      refresh()
      return { ok: true, message: t("cad.viewport.p1-insertions-of-block-p0-selected", { p0: String(name), p1: String(targets.length) }) }
    }

    /** 把视图缩放到给定图元的包围盒（定位插入时用）。 */
    function fitToEntities(entities) {
      const bounds = boundsOfEntities(entities)
      if (bounds === null) return false
      applyFit(bounds)
      return true
    }

    /** 从选中插入进入块编辑；没有选中或选中的不是插入时给出可读原因。 */
    function editSelectedBlock() {
      if (blockEdit !== null) {
        return {
          ok: false,
          message: t("cad.viewport.editing-block-p0-only-supports-editing-one-layer", { p0: String(blockEdit.name) }),
        }
      }
      const selectedInserts = editor.entities.filter(
        (entity) => entity.kind === 'insert' && editor.selection.has(entity.id),
      )
      if (selectedInserts.length === 0) {
        return { ok: false, message: t("cad.viewport.please-select-a-block-to-insert-first-or-click-e") }
      }
      const names = [...new Set(selectedInserts.map((entity) => entity.blockName))]
      if (names.length > 1) {
        return { ok: false, message: t("cad.viewport.the-selected-insertion-belongs-to-multiple-block") }
      }
      return enterBlockEdit(names[0])
    }

    /**
     * 进入块编辑模式：隔离显示块定义、隐藏其它图元，并换用临时撤销栈。
     *
     * 支持"一层"：块定义里可以包含嵌套 INSERT（按现有递归展开显示/作为整体
     * 选择），但不能在编辑期间再进入另一个块的定义。这避免了循环嵌套编辑和
     * 保存时的定义互相覆盖。
     */
    function enterBlockEdit(name) {
      if (blockEdit !== null) {
        return {
          ok: false,
          message:
            t("cad.viewport.editing-block-p0-only-supports-editing-one-layer-2", { p0: String(blockEdit.name) }) +
            t("cad.viewport.please-save-or-cancel-first-deep-blocks-remain-r"),
        }
      }
      if (space !== 'model') {
        return { ok: false, message: t("cad.viewport.block-editing-is-only-available-in-model-space-p") }
      }
      const block = findBlock(blocks, name)
      if (block === null) return { ok: false, message: t("cad.viewport.block-p0-does-not-exist", { p0: String(name) }) }
      blockEdit = {
        name: block.name,
        block,
        previousDefinition: block.entities,
        documentEntities: editor.entities,
        documentSelection: new Set(editor.selection),
        documentStack: editor.stack,
        hiddenLayers: new Set(editor.hiddenLayers),
        // 对象级隐藏也是视图状态：块编辑期间 `load` 会清空，退出时必须还回来。
        hiddenEntities: new Set(editor.hiddenEntities),
      }
      // 临时栈：编辑期间的每一步都能撤销，但退出时（取消）整段丢弃；
      // 保存时只把最终定义作为一条命令压回原栈。
      editor.stack = new CommandStack()
      editor.hiddenLayers.clear()
      editor.load({
        layers: layerNames.length > 0 ? layerNames : [currentLayer],
        entities: Array.isArray(block.entities) ? block.entities : [],
      })
      fit()
      refresh()
      emitMessage(
        'info',
        t("cad.viewport.block-editing-isolated-block-p0-p1-entities-all", { p0: String(block.name), p1: String(block.entities.length) }),
      )
      return {
        ok: true,
        message: t("cad.viewport.editing-block-p0-all-inserted-instances-will-be", { p0: String(block.name) }),
        editingBlock: block.name,
      }
    }

    /** 保存块编辑：把当前图元写成新定义，一次 undo 回退整次编辑。 */
    function saveBlockEdit() {
      if (blockEdit === null) return { ok: false, message: t("cad.viewport.there-are-currently-no-blocks-being-edited") }
      const session = blockEdit
      const edited = editor.entities.map((entity) => entityPayload(entity))
      blockEdit = null
      editor.hiddenLayers = session.hiddenLayers
      editor.hiddenEntities = session.hiddenEntities
      editor.entities = session.documentEntities
      editor.selection = new Set(session.documentSelection)
      editor.stack = session.documentStack
      editor.transaction(t("cad.viewport.edit-block-p0", { p0: String(session.name) }), () => {
        const previous = session.block.entities
        session.block.entities = edited
        return () => {
          session.block.entities = previous
        }
      })
      // 定义变了：重算所有插入的显示几何，再把视图拉回整张图。
      refreshInsertPreviews()
      fit()
      refresh()
      emitMessage(
        'info',
        t("cad.viewport.block-p0-has-been-saved-p1-entities-all-inserted", { p0: String(session.name), p1: String(edited.length) }),
      )
      return {
        ok: true,
        message: t("cad.viewport.block-p0-saved-all-inserted-instances-updated-un", { p0: String(session.name) }),
        entityCount: edited.length,
      }
    }

    /** 取消块编辑：还原文档图元与撤销栈，块定义一个字节都不改。 */
    function cancelBlockEdit() {
      if (blockEdit === null) return { ok: false, message: t("cad.viewport.there-are-currently-no-blocks-being-edited") }
      const session = blockEdit
      blockEdit = null
      editor.hiddenLayers = session.hiddenLayers
      editor.hiddenEntities = session.hiddenEntities
      editor.entities = session.documentEntities
      editor.selection = new Set(session.documentSelection)
      editor.stack = session.documentStack
      editor.replaceEntities(session.documentEntities, session.documentSelection)
      fit()
      refresh()
      emitMessage('hint', t("cad.viewport.editing-of-block-p0-cancelled-document-unchanged", { p0: String(session.name) }))
      return { ok: true, message: t("cad.viewport.editing-of-block-p0-cancelled-document-unchanged-2", { p0: String(session.name) }) }
    }

    /** 炸开选中的块插入：块定义里的图元按插入变换展开成普通图元。 */
    function explodeBlockSelection() {
      const targets = editor.entities.filter(
        (entity) => entity.kind === 'insert' && editor.selection.has(entity.id),
      )
      if (targets.length === 0) return { ok: false, message: t("cad.viewport.please-select-the-block-you-want-to-explode-firs") }
      let total = 0
      let missing = 0
      for (const insert of targets) {
        const pieces = expandInsert(insert, blocks)
        if (pieces.length === 0) {
          missing += 1
          continue
        }
        // 展开出的图元沿用块定义里的图层；插入本身被替换掉（一条撤销）。
        editor.addEntities(pieces, t("cad.viewport.explode-block-p0", { p0: String(insert.blockName) }))
        total += pieces.length
        editor.setSelection([insert.id])
        editor.deleteSelected()
      }
      refreshInsertPreviews()
      if (total === 0) {
        return {
          ok: false,
          message:
            missing > 0
              ? t("cad.viewport.block-definition-does-not-exist-dangling-referen")
              : t("cad.viewport.the-selected-block-insert-has-no-explodable-geom"),
        }
      }
      return {
        ok: true,
        message: t("cad.viewport.exploded-p0-blocks-inserted-p1-entities", { p0: String(targets.length - missing), p1: String(total) }) +
          (missing > 0 ? t("cad.viewport.p0-skipped-due-to-missing-block-definition", { p0: String(missing) }) : ''),
      }
    }

    /* ── 标注 / 文字样式（文档数据；管理器与当前样式命令共用） ── */

    /** 当前文字样式的有效字高：固定高度优先，否则新建文字用 300（历史口径）。 */
    function currentTextHeight() {
      const style = findTextStyle(textStyles, textStyleCurrent)
      return style.height > 0 ? style.height : DEFAULT_TEXT_HEIGHT
    }

    /** 标注样式快照（管理器读；拷贝一份避免 UI 直接改内部数组）。 */
    function dimStyleState() {
      return {
        styles: dimStyles.map((style) => ({ ...style })),
        current: dimStyleCurrent,
        textStyles: textStyles.map((style) => ({ ...style })),
      }
    }
    function textStyleState() {
      return {
        styles: textStyles.map((style) => ({ ...style })),
        current: textStyleCurrent,
      }
    }

    /** 新建标注样式 = 复制当前（参数全拷贝，名字自动去重）。 */
    function createDimStyle(name) {
      const target =
        typeof name === 'string' && name.trim() !== ''
          ? name.trim()
          : copyStyleName(dimStyles, dimStyleCurrent)
      const checked = validateStyleName(target, dimStyles)
      if (checked.ok !== true) return { ok: false, message: checked.message }
      const style = { ...findDimStyle(dimStyles, dimStyleCurrent), name: checked.name }
      dimStyles = [...dimStyles, style]
      refresh()
      emitMessage('info', t("cad.viewport.new-dimension-style-p0-has-been-created-copied-f", { p0: String(style.name), p1: String(dimStyleCurrent) }))
      return { ok: true, message: t("cad.viewport.new-dimension-style-p0-has-been-created", { p0: String(style.name) }), name: style.name }
    }

    function createTextStyle(name) {
      const target =
        typeof name === 'string' && name.trim() !== ''
          ? name.trim()
          : copyStyleName(textStyles, textStyleCurrent)
      const checked = validateStyleName(target, textStyles)
      if (checked.ok !== true) return { ok: false, message: checked.message }
      const style = { ...findTextStyle(textStyles, textStyleCurrent), name: checked.name }
      textStyles = [...textStyles, style]
      refresh()
      emitMessage('info', t("cad.viewport.new-text-style-p0-has-been-created-copied-from-p", { p0: String(style.name), p1: String(textStyleCurrent) }))
      return { ok: true, message: t("cad.viewport.new-text-style-p0-has-been-created", { p0: String(style.name) }), name: style.name }
    }

    /** 改标注样式参数（数值/颜色/文字样式引用）。 */
    function updateDimStyle(name, patch) {
      const index = dimStyles.findIndex(
        (style) => style.name.toLowerCase() === String(name ?? '').toLowerCase(),
      )
      if (index < 0) return { ok: false, message: t("cad.viewport.dimension-style-p0-does-not-exist", { p0: String(name) }) }
      const current = dimStyles[index]
      const next = { ...current }
      for (const field of [
        'textHeight',
        'arrowSize',
        'extensionOffset',
        'extensionExtend',
        'dimLineGap',
        'precision',
        'scale',
      ]) {
        if (patch?.[field] === undefined) continue
        const result = clampStyleParam(current, field, patch[field])
        if (result.ok !== true) return { ok: false, message: result.message }
        next[field] = result.value
      }
      if (patch?.textStyle !== undefined) {
        const candidate = typeof patch.textStyle === 'string' ? patch.textStyle.trim() : ''
        const found = textStyles.find(
          (style) => style.name.toLowerCase() === candidate.toLowerCase(),
        )
        if (found === undefined) {
          return { ok: false, message: t("cad.viewport.text-style-p0-does-not-exist-please-create-it-in", { p0: String(candidate) }) }
        }
        next.textStyle = found.name
      }
      if (patch?.color !== undefined) {
        if (patch.color === null || patch.color === '') delete next.color
        else if (typeof patch.color === 'string' && /^#[0-9a-fA-F]{6}$/.test(patch.color)) {
          next.color = patch.color.toLowerCase()
        } else return { ok: false, message: t("cad.viewport.color-format-should-be-rrggbb") }
      }
      dimStyles = dimStyles.map((style, position) => (position === index ? next : style))
      refresh()
      return { ok: true, message: t("cad.viewport.label-style-p0-has-been-modified", { p0: String(next.name) }) }
    }

    /** 改文字样式参数（字体/大字体/高度/宽高比/倾斜）。 */
    function updateTextStyle(name, patch) {
      const index = textStyles.findIndex(
        (style) => style.name.toLowerCase() === String(name ?? '').toLowerCase(),
      )
      if (index < 0) return { ok: false, message: t("cad.viewport.text-style-p0-does-not-exist", { p0: String(name) }) }
      const current = textStyles[index]
      const next = { ...current }
      if (patch?.fontFamily !== undefined) {
        const font = typeof patch.fontFamily === 'string' ? patch.fontFamily.trim() : ''
        if (font === '') return { ok: false, message: t("cad.viewport.font-family-cannot-be-empty") }
        next.fontFamily = font
      }
      if (patch?.bigFont !== undefined) {
        if (patch.bigFont === null || String(patch.bigFont).trim() === '') delete next.bigFont
        else next.bigFont = String(patch.bigFont).trim()
      }
      if (patch?.height !== undefined) {
        const value = Number(patch.height)
        if (!Number.isFinite(value) || value < 0) {
          return { ok: false, message: t("cad.viewport.fixed-height-cannot-be-negative") }
        }
        next.height = value
      }
      if (patch?.widthFactor !== undefined) {
        const value = Number(patch.widthFactor)
        if (!Number.isFinite(value) || !(value > 0)) {
          return { ok: false, message: t("cad.viewport.aspect-ratio-must-be-greater-than-0") }
        }
        next.widthFactor = value
      }
      if (patch?.oblique !== undefined) {
        const value = Number(patch.oblique)
        if (!Number.isFinite(value)) return { ok: false, message: t("cad.viewport.tilt-angle-must-be-a-number") }
        next.oblique = value
      }
      textStyles = textStyles.map((style, position) => (position === index ? next : style))
      refresh()
      return { ok: true, message: t("cad.viewport.text-style-p0-has-been-modified", { p0: String(next.name) }) }
    }

    /** 重命名标注样式（Standard 不可改名；引用它的标注同步改）。 */
    function renameDimStyle(name, nextName) {
      const current = dimStyles.find(
        (style) => style.name.toLowerCase() === String(name ?? '').toLowerCase(),
      )
      if (current === undefined) return { ok: false, message: t("cad.viewport.dimension-style-p0-does-not-exist", { p0: String(name) }) }
      if (current.name.toLowerCase() === 'standard') {
        return { ok: false, message: t("cad.viewport.the-built-in-standard-cannot-be-renamed-paramete") }
      }
      const checked = validateStyleName(nextName, dimStyles, { allowName: current.name })
      if (checked.ok !== true) return { ok: false, message: checked.message }
      if (checked.name.toLowerCase() === current.name.toLowerCase()) {
        return { ok: false, message: t("cad.viewport.the-old-and-new-names-are-the-same") }
      }
      const oldLabel = current.name
      const oldKey = oldLabel.toLowerCase()
      dimStyles = dimStyles.map((style) =>
        style.name.toLowerCase() === oldKey ? { ...style, name: checked.name } : style,
      )
      if (dimStyleCurrent.toLowerCase() === oldKey) dimStyleCurrent = checked.name
      editor.transaction(t("cad.viewport.rename-dimension-style-p0", { p0: String(oldLabel) }), () => {
        const previous = []
        for (const entity of editor.entities) {
          if (entity.kind !== 'dimension') continue
          const style = typeof entity.style === 'string' ? entity.style : 'Standard'
          if (style.toLowerCase() !== oldKey) continue
          previous.push([entity, entity.style])
          entity.style = checked.name
        }
        return () => {
          for (const [entity, style] of previous) entity.style = style
        }
      })
      refresh()
      return { ok: true, message: t("cad.viewport.dimension-style-p0-has-been-renamed-to-p1", { p0: String(oldLabel), p1: String(checked.name) }) }
    }

    /** 重命名文字样式（Standard 不可改名；文字与标注样式的引用同步改）。 */
    function renameTextStyle(name, nextName) {
      const current = textStyles.find(
        (style) => style.name.toLowerCase() === String(name ?? '').toLowerCase(),
      )
      if (current === undefined) return { ok: false, message: t("cad.viewport.text-style-p0-does-not-exist", { p0: String(name) }) }
      if (current.name.toLowerCase() === 'standard') {
        return { ok: false, message: t("cad.viewport.the-built-in-standard-cannot-be-renamed-paramete") }
      }
      const checked = validateStyleName(nextName, textStyles, { allowName: current.name })
      if (checked.ok !== true) return { ok: false, message: checked.message }
      if (checked.name.toLowerCase() === current.name.toLowerCase()) {
        return { ok: false, message: t("cad.viewport.the-old-and-new-names-are-the-same") }
      }
      const oldLabel = current.name
      const oldKey = oldLabel.toLowerCase()
      textStyles = textStyles.map((style) =>
        style.name.toLowerCase() === oldKey ? { ...style, name: checked.name } : style,
      )
      if (textStyleCurrent.toLowerCase() === oldKey) textStyleCurrent = checked.name
      // 标注样式里的 DIMTXSTY 引用也要跟着改（否则保存时后端报悬空引用）。
      dimStyles = dimStyles.map((style) =>
        style.textStyle.toLowerCase() === oldKey ? { ...style, textStyle: checked.name } : style,
      )
      editor.transaction(t("cad.viewport.rename-text-style-p0", { p0: String(oldLabel) }), () => {
        const previous = []
        for (const entity of editor.entities) {
          if (entity.kind !== 'text') continue
          const style = typeof entity.style === 'string' ? entity.style : 'Standard'
          if (style.toLowerCase() !== oldKey) continue
          previous.push([entity, entity.style])
          entity.style = checked.name
        }
        return () => {
          for (const [entity, style] of previous) entity.style = style
        }
      })
      refresh()
      return { ok: true, message: t("cad.viewport.text-style-p0-has-been-renamed-to-p1", { p0: String(oldLabel), p1: String(checked.name) }) }
    }

    /** 删除标注样式：Standard / 被引用时**可读拒绝**（不静默改实体）。 */
    function deleteDimStyle(name) {
      const style = dimStyles.find(
        (candidate) => candidate.name.toLowerCase() === String(name ?? '').toLowerCase(),
      )
      if (style === undefined) return { ok: false, message: t("cad.viewport.dimension-style-p0-does-not-exist", { p0: String(name) }) }
      if (style.name.toLowerCase() === 'standard') {
        return { ok: false, message: t("cad.viewport.the-built-in-standard-cannot-be-deleted-change-p") }
      }
      const used = styleUsageOf([...editor.entities, ...paperEntities], 'dimension', style.name)
      if (used > 0) {
        return {
          ok: false,
          message: t("cad.viewport.label-style-p0-is-being-used-by-p1-labels-change", { p0: String(style.name), p1: String(used) }),
        }
      }
      dimStyles = dimStyles.filter((candidate) => candidate !== style)
      if (dimStyleCurrent.toLowerCase() === style.name.toLowerCase()) {
        dimStyleCurrent = resolveStyleName('Standard', dimStyles)
      }
      refresh()
      return { ok: true, message: t("cad.viewport.dimension-style-p0-has-been-deleted", { p0: String(style.name) }) }
    }

    /** 删除文字样式：Standard / 被文字或标注样式引用时拒绝。 */
    function deleteTextStyle(name) {
      const style = textStyles.find(
        (candidate) => candidate.name.toLowerCase() === String(name ?? '').toLowerCase(),
      )
      if (style === undefined) return { ok: false, message: t("cad.viewport.text-style-p0-does-not-exist", { p0: String(name) }) }
      if (style.name.toLowerCase() === 'standard') {
        return { ok: false, message: t("cad.viewport.the-built-in-standard-cannot-be-deleted-change-p") }
      }
      const users = dimStyles.filter(
        (candidate) => candidate.textStyle.toLowerCase() === style.name.toLowerCase(),
      )
      if (users.length > 0) {
        return {
          ok: false,
          message:
            t("cad.viewport.text-style-p0-is-referenced-by-markup-style-p1", { p0: String(style.name), p1: String(users.map((item) => t('cad.list.quoted', { value: String(item.name) })).join(t('cad.list.separator'))) }) +
            t("cad.viewport.please-change-the-text-style-of-these-annotation"),
        }
      }
      const used = styleUsageOf([...editor.entities, ...paperEntities], 'text', style.name)
      if (used > 0) {
        return {
          ok: false,
          message: t("cad.viewport.text-style-p0-is-in-use-by-p1-text-change-the-st", { p0: String(style.name), p1: String(used) }),
        }
      }
      textStyles = textStyles.filter((candidate) => candidate !== style)
      if (textStyleCurrent.toLowerCase() === style.name.toLowerCase()) {
        textStyleCurrent = resolveStyleName('Standard', textStyles)
      }
      refresh()
      return { ok: true, message: t("cad.viewport.text-style-p0-has-been-deleted", { p0: String(style.name) }) }
    }

    function setCurrentDimStyle(name) {
      const style = dimStyles.find(
        (candidate) => candidate.name.toLowerCase() === String(name ?? '').toLowerCase(),
      )
      if (style === undefined) return { ok: false, message: t("cad.viewport.dimension-style-p0-does-not-exist", { p0: String(name) }) }
      if (dimStyleCurrent === style.name) {
        return { ok: false, message: t("cad.viewport.p0-is-already-the-current-annotation-style", { p0: String(style.name) }) }
      }
      dimStyleCurrent = style.name
      emitMessage('info', t("cad.viewport.current-dimension-style-p0", { p0: String(style.name) }))
      refresh()
      return { ok: true, message: t("cad.viewport.the-current-label-style-is-set-to-p0", { p0: String(style.name) }) }
    }

    function setCurrentTextStyle(name) {
      const style = textStyles.find(
        (candidate) => candidate.name.toLowerCase() === String(name ?? '').toLowerCase(),
      )
      if (style === undefined) return { ok: false, message: t("cad.viewport.text-style-p0-does-not-exist", { p0: String(name) }) }
      if (textStyleCurrent === style.name) {
        return { ok: false, message: t("cad.viewport.p0-is-already-the-current-text-style", { p0: String(style.name) }) }
      }
      textStyleCurrent = style.name
      emitMessage('info', t("cad.viewport.current-text-style-p0", { p0: String(style.name) }))
      refresh()
      return { ok: true, message: t("cad.viewport.the-current-text-style-has-been-set-to-p0", { p0: String(style.name) }) }
    }

    /**
     * 改单个图元的样式名（属性面板；一次撤销可还原）。
     */
    function setEntityStyle(id, styleName) {
      const entity = editor.entities.find((candidate) => candidate.id === id)
      if (entity === undefined) return { ok: false, message: t("cad.editor.primitive-p0-does-not-exist", { p0: String(id) }) }
      const isDimension = entity.kind === 'dimension'
      if (!isDimension && entity.kind !== 'text') {
        return { ok: false, message: t("cad.viewport.only-label-and-text-entities-have-styles") }
      }
      const styles = isDimension ? dimStyles : textStyles
      const target = styles.find(
        (style) => style.name.toLowerCase() === String(styleName ?? '').toLowerCase(),
      )
      if (target === undefined) {
        return {
          ok: false,
          message: t("cad.viewport.p0style-p1-does-not-exist", { p0: String(isDimension ? t("cad.commands.dimension") : t("cad.commands.text")), p1: String(styleName) }),
        }
      }
      if ((entity.style ?? 'Standard') === target.name) {
        return { ok: false, message: t("cad.viewport.style-p0-already-used", { p0: String(target.name) }) }
      }
      const previous = entity.style
      editor.transaction(t("cad.viewport.change-p0-style", { p0: String(isDimension ? t("cad.commands.dimension") : t("cad.commands.text")) }), () => {
        entity.style = target.name
        return () => {
          entity.style = previous
        }
      })
      refresh()
      return { ok: true, message: t("cad.viewport.changed-to-style-p0", { p0: String(target.name) }) }
    }

    /** 新建标注/文字要落的样式（工具会话与命令共用）。 */
    function currentStyles() {
      return {
        dimStyle: dimStyleCurrent,
        textStyle: textStyleCurrent,
        textHeight: currentTextHeight(),
      }
    }

    /* ── 文字 / 引线输入 ──────────────────────────────────── */

    const annotationLayerName = () => (layerNames.includes(t("cad.commands.dimension")) ? t("cad.commands.dimension") : currentLayer)

    /** 高度/角度阶段按 Enter：接受当前文字样式的字高 / 旋转角 0。 */
    function acceptAnnotationDefault() {
      if (pendingText === null) return { ok: true }
      if (pendingText.step === 'height') {
        pendingText.textHeight = Number.isFinite(pendingText.defaultHeight)
          ? pendingText.defaultHeight
          : currentTextHeight()
        pendingText.step = 'angle'
        emitMessage('hint', t("cad.viewport.text-height-p0-please-enter-the-rotation-angle-d", { p0: String(pendingText.textHeight) }))
        refresh()
        return { ok: true }
      }
      if (pendingText.step === 'angle') {
        pendingText.rotation = 0
        pendingText.step = 'text'
        emitMessage('hint', t("cad.viewport.please-enter-text-content-and-press-enter-to-con"))
        refresh()
        return { ok: true }
      }
      return { ok: true }
    }

    /**
     * 命令行受 `pendingText` 标注的字高/旋转角数值。
     *
     * 高度必须是大于 0 的数，非法值留在高度步骤；角度为度数（可为负），
     * 写入图元时按现有 schema 转成 `rotation` 弧度。
     */
    function applyAnnotationScalar(step, value) {
      if (pendingText === null) return { ok: false, message: t("cad.viewport.there-is-currently-no-callout-text-awaiting-conf") }
      if (step === 'height') {
        if (!Number.isFinite(value) || !(value > 0)) {
          emitMessage('error', t("cad.viewport.text-height-must-be-a-number-greater-than-0-ente"))
          refreshPrompt()
          return { ok: false }
        }
        pendingText.textHeight = value
        pendingText.step = 'angle'
        emitMessage('hint', t("cad.viewport.text-height-p0-please-enter-the-rotation-angle-d", { p0: String(value) }))
        refresh()
        return { ok: true }
      }
      if (step === 'angle') {
        if (!Number.isFinite(value)) {
          emitMessage('error', t("cad.viewport.the-rotation-angle-must-be-a-number-use-0-for-en"))
          refreshPrompt()
          return { ok: false }
        }
        pendingText.rotation = (value * Math.PI) / 180
        pendingText.step = 'text'
        emitMessage('hint', t("cad.viewport.please-enter-text-content-and-press-enter-to-con"))
        refresh()
        return { ok: true }
      }
      return { ok: false, message: t("cad.viewport.there-is-currently-no-callout-text-awaiting-conf") }
    }

    function commitPendingText(text) {
      if (pendingText === null) return { ok: false, message: t("cad.viewport.there-is-currently-no-text-waiting-to-be-entered") }
      if (pendingText.step !== 'text') {
        return { ok: false, message: t("cad.viewport.please-confirm-the-text-height-and-rotation-angl") }
      }
      const value = typeof text === 'string' ? text.trim() : ''
      if (value === '') return { ok: false, message: t("cad.viewport.text-content-cannot-be-empty-esc-to-cancel") }
      const { anchor, tool: sourceTool } = pendingText
      const textHeight =
        Number.isFinite(pendingText.textHeight)
          ? pendingText.textHeight
          : Number.isFinite(pendingText.defaultHeight)
            ? pendingText.defaultHeight
            : currentTextHeight()
      const rotation = Number.isFinite(pendingText.rotation) ? pendingText.rotation : 0
      const layer = annotationLayerName()
      const entities =
        sourceTool === 'leader'
          ? buildLeader({
              points: anchor,
              label: value,
              layer,
              textStyle: textStyleCurrent,
              textHeight,
              rotation,
            })
          : buildText({
              point: anchor[0],
              text: value,
              layer,
              style: textStyleCurrent,
              textHeight,
              rotation,
            })
      pendingText = null
      if (entities.length === 0) return { ok: false, message: t("cad.viewport.unable-to-create-text-entity-point-is-invalid") }
      const ids = editor.addEntities(entities, sourceTool === 'leader' ? t("cad.commands.leader-2") : t("cad.commands.single-line-text"))
      setTool('select')
      emitMessage('info', t("cad.viewport.p0-p1-entities-created-2", { p0: String(ids.length), p1: String(sourceTool === 'leader' ? t("cad.commands.leader-2") : t("cad.commands.text")) }))
      refresh()
      return { ok: true, message: t("cad.viewport.p0-p1-entities-created-2", { p0: String(ids.length), p1: String(sourceTool === 'leader' ? t("cad.commands.leader-2") : t("cad.commands.text")) }) }
    }

    /* ── 命令栏（底部 dock 的命令标签） ───────────────────── */

    function lastPendingPoint() {
      if (pendingText !== null) {
        const anchor = pendingText.anchor
        return anchor.length > 0 ? anchor[anchor.length - 1] : null
      }
      const activeSession = modifySession ?? session
      if (activeSession !== null && activeSession.started) {
        const points = activeSession.pending
        return points.length > 0 ? points[points.length - 1] : null
      }
      return null
    }

    function backspaceCommand() {
      if (session !== null && session.started) {
        const res = session.undoVertex()
        if (res.undone) {
          emitMessage('hint', t("cad.viewport.abandoned-last-point"))
          refreshPrompt()
          refresh()
          return true
        }
      }
      return false
    }

    /**
     * 执行命令栏的一行输入。
     *
     * 返回 `{ ok, message }`：dock 只在 `ok===false` 时额外写一条错误
     * （其余反馈已经通过 `bio:draft-command-message` 事件写进历史）。
     */
    function runCommandLine(text) {
      const raw = typeof text === 'string' ? text : ''
      // 提交即清掉上一帧的输入回显（命令坞通常也会派发空串，这里兜住脚本入口）。
      if (draftCommandInput !== '') {
        draftCommandInput = ''
        refreshDynamicInput()
      }
      const activeSession = modifySession ?? session
      const toolOptions = activeSession !== null && typeof activeSession.toolOptions === 'function'
        ? activeSession.toolOptions()
        : []
      const awaitingText = pendingText !== null && pendingText.step === 'text'
      const acceptsNumber =
        pendingText !== null
          ? pendingText.step === 'height' || pendingText.step === 'angle'
          : modifySession !== null
            ? modifySession.acceptsNumber()
            : (session !== null && session.started)
      const resolved = resolveCommandInput(raw, {
        awaitingText,
        lastPoint: lastPendingPoint(),
        sessionActive: activeSession !== null,
        toolOptions,
        acceptsNumber,
      })
      if (resolved.kind === 'empty') {
        if (pendingText !== null) {
          // 字高/旋转角阶段：空回车接受默认值；文字内容阶段空内容不允许提交。
          if (pendingText.step === 'height' || pendingText.step === 'angle') {
            return acceptAnnotationDefault()
          }
          emitMessage('error', t("cad.viewport.please-enter-text-content-first-esc-to-cancel"))
          return { ok: false }
        }
        if (modifySession !== null) {
          applyModifyResult(modifySession.finish())
          return { ok: true }
        }
        if (session !== null && session.started) {
          commit(session.finish())
          return { ok: true }
        }
        if (session !== null && !session.started && toggleSegmentPickMode()) {
          return { ok: true }
        }
        if (lastCommand !== null) {
          emitMessage('echo', t("cad.viewport.command-p0", { p0: String(COMMANDS[lastCommand]?.label ?? lastCommand) }))
          handleCommand(lastCommand)
          return { ok: true }
        }
        return { ok: true }
      }
      if (resolved.kind === 'text') {
        const result = commitPendingText(resolved.text)
        if (result.ok !== true) emitMessage('error', result.message)
        return result
      }
      // 字高/旋转角阶段只接受数值：坐标、命令或未知输入都留在当前步骤。
      if (pendingText !== null && resolved.kind !== 'number') {
        const step = pendingText.step
        emitMessage(
          'error',
          step === 'height'
            ? t("cad.viewport.please-enter-the-text-height-a-number-greater-th")
            : step === 'angle'
              ? t("cad.viewport.please-enter-the-rotation-angle-in-degrees-use-0")
              : t("cad.viewport.please-enter-text-in-the-command-bar-first-esc-t"),
        )
        return { ok: false }
      }
      // 点选线段模式：只用鼠标点击线段，暂不把命令/坐标喂给会话。
      if (session !== null && session.segmentPick === true) {
        emitMessage('hint', t("cad.viewport.please-click-on-a-line-enter-to-return-to-manual"))
        return { ok: true }
      }
      if (resolved.kind === 'option') {
        if (modifySession !== null) {
          applyModifyResult(modifySession.setOption(resolved.option))
          return { ok: true }
        }
        if (session !== null) {
          const opt = session.setOption(resolved.option)
          if (opt.result !== undefined) {
            commit(opt.result)
          } else if (typeof opt.message === 'string' && opt.message !== '') {
            emitMessage('hint', opt.message)
          }
          refreshPrompt()
          refresh()
          return { ok: true }
        }
      }
      if (resolved.kind === 'number') {
        if (pendingText !== null) {
          return applyAnnotationScalar(pendingText.step, resolved.value)
        }
        if (space !== 'model') {
          emitMessage('error', t("cad.viewport.the-model-size-cannot-be-entered-in-the-layout-s"))
          return { ok: false }
        }
        if (modifySession !== null) {
          if (modifySession.acceptsNumber()) {
            applyModifyResult(modifySession.commitScalar(resolved.value))
            return { ok: true }
          }
          const origin = lastPendingPoint()
          const nextPt = pointFromDistanceDirection(
            origin,
            [hover.worldX, hover.worldY],
            resolved.value,
            orthoEnabled,
          )
          if (nextPt === null) {
            emitMessage('error', t("cad.viewport.current-step-requires-a-valid-distance-or-positi"))
            return { ok: false }
          }
          applyModifyResult(modifySession.clickPoint(nextPt[0], nextPt[1]))
          return { ok: true }
        }
        if (session !== null) {
          if (tool === 'circle' || (tool === 'rectangle' && session.mode === 'dimensions')) {
            const scalarRes = session.commitScalar(resolved.value, {
              cursor: [hover.worldX, hover.worldY],
            })
            if (scalarRes !== null) {
              commit(scalarRes)
              refreshPrompt()
              refresh()
              return { ok: true }
            }
          }
          const origin = lastPendingPoint()
          const nextPt = pointFromDistanceDirection(
            origin,
            [hover.worldX, hover.worldY],
            resolved.value,
            orthoEnabled,
          )
          if (nextPt === null) {
            emitMessage('error', t("cad.viewport.direct-distance-input-requires-first-determining"))
            return { ok: false }
          }
          commit(session.click(nextPt[0], nextPt[1]))
          return { ok: true }
        }
      }
      if (resolved.kind === 'point') {
        if (space !== 'model') {
          emitMessage('error', t("cad.viewport.model-coordinates-cannot-be-entered-in-layout-sp"))
          return { ok: false }
        }
        if (modifySession !== null) {
          applyModifyResult(modifySession.clickPoint(resolved.point[0], resolved.point[1]))
          return { ok: true }
        }
        if (session === null) {
          emitMessage('error', t("cad.viewport.there-is-currently-no-command-to-wait-for-the-po"))
          return { ok: false }
        }
        if (tool === 'rectangle' && session.mode === 'dimensions' && !raw.trim().startsWith('@')) {
          const pairRes = session.commitPair(resolved.point[0], resolved.point[1])
          if (pairRes !== null) {
            commit(pairRes)
            return { ok: true }
          }
        }
        commit(session.click(resolved.point[0], resolved.point[1]))
        return { ok: true }
      }
      if (resolved.kind === 'command') {
        if (COMMANDS[resolved.commandId] === undefined) {
          emitMessage('error', t("cad.viewport.unknown-command-p0", { p0: String(resolved.commandId) }))
          return { ok: false }
        }
        emitMessage('echo', t("cad.viewport.command-p0", { p0: String(COMMANDS[resolved.commandId].label) }))
        handleCommand(resolved.commandId)
        return { ok: true }
      }
      emitMessage('error', t("cad.viewport.unknown-command-p0-can-enter-line-circle-dimline", { p0: String(resolved.text) }))
      return { ok: false }
    }

    function cancelCommand() {
      // 取消命令时输入回显一并清掉（提示失活后气泡不再显示旧文本）。
      if (draftCommandInput !== '') {
        draftCommandInput = ''
        refreshDynamicInput()
      }
      if (boxAnchor !== null) {
        cancelBoxSelection()
        return { ok: true, message: t("cad.viewport.window-selection-cancelled") }
      }
      if (pendingText !== null) {
        pendingText = null
        emitMessage('hint', t("cad.viewport.text-input-cancelled"))
        setTool('select')
        return { ok: true, message: t("cad.commands.cancelled") }
      }
      if (session !== null || modifySession !== null || tool !== 'select') {
        const guidedTool = modifySession?.toolId ?? null
        session?.cancel()
        modifySession = null
        pending.id = null
        setTool('select')
        if (guidedTool === 'erase') {
          emitMessage('hint', t("cad.viewport.deletion-has-been-cancelled-no-objects-have-been"))
          return { ok: true, message: t("cad.viewport.deletion-cancelled-object-unchanged") }
        }
        if (guidedTool === 'explode') {
          emitMessage('hint', t("cad.viewport.the-explosion-has-been-cancelled-and-no-objects"))
          return { ok: true, message: t("cad.viewport.the-explosion-has-been-cancelled-and-the-object") }
        }
        return { ok: true, message: t("cad.viewport.current-command-cancelled") }
      }
      if (space !== 'model' && selectedViewportId !== null) {
        selectedViewportId = null
        refresh()
        return { ok: true, message: t("cad.viewport.viewport-selection-cancelled") }
      }
      return { ok: true, message: t("cad.viewport.no-commands-are-being-executed") }
    }

    /* ── 文件读写（真实路径） ─────────────────────────────── */

    /** 保存时要丢掉的纯客户端字段（不写进 DXF）。 */
    const PAYLOAD_SKIP = new Set(['id', 'preview', 'xrefId', 'derived', 'derivedFrom'])

    /**
     * 编辑器图元 → 保存载荷。
     *
     * 用"跳过客户端字段"而不是白名单：P6.2/P317 的可选字段会持续增加，
     * 白名单迟早漏一个（漏一个就等于保存时静默丢掉）。
     */
    function entityPayload(entity) {
      const out = {
        kind: entity.kind,
        layer: entity.layer,
        points: [...(entity.points ?? [])],
      }
      for (const [key, value] of Object.entries(entity)) {
        if (PAYLOAD_SKIP.has(key) || value === undefined) continue
        if (key === 'kind' || key === 'layer' || key === 'points') continue
        out[key] = value
      }
      // INSERT 的插入点以二维 `points` 为准（夹点/粘贴只改 points）；points3d
      // 必须跟着重算，否则保存时会把粘贴前的位置写进文件。
      if (entity.kind === 'insert' && out.points.length >= 2) {
        out.points3d = [out.points[0], out.points[1], 0]
      }
      return out
    }

    /** 布局视口 → 真实 DXF VIEWPORT 图元（纸面坐标 + 模型视图中心/高度）。 */
    function viewportPayload(layout, viewport) {
      const scale = viewport.scale > 0 ? viewport.scale : 1
      return {
        kind: 'viewport',
        layer: '0',
        layout: layout.name,
        points: [viewport.x + viewport.width / 2, viewport.y + viewport.height / 2],
        width: viewport.width,
        height: viewport.height,
        viewCenter: [viewport.centerX, viewport.centerY],
        viewHeight: viewport.height / scale,
        viewportId: viewport.id,
        ...(viewport.locked === true ? { locked: true } : {}),
      }
    }

    /** 文件名（外部参照在图纸目录里只认纯文件名）。 */
    const baseName = (path) =>
      typeof path === 'string' ? path.split(/[\\/]/).pop() ?? path : ''

    /** 当前图纸的保存载荷：图层 + 图元（模型/图纸空间）+ 块/布局/参照/编组。 */
    function drawingPayload() {
      syncLayerNames()
      const entities = editor.entities.map(entityPayload)
      for (const layout of layouts) {
        // 未解析的 autoFit 视口先按模型范围解析，否则写出的 viewHeight 是 0。
        resolveAutoFit(layout)
        for (const viewport of layout.viewports) entities.push(viewportPayload(layout, viewport))
      }
      for (const paper of paperEntities) entities.push(entityPayload(paper))
      // 编组成员：编辑器 id → 顶层 entities 下标（前面先写模型图元，下标一致）。
      const indexOfId = new Map(editor.entities.map((entity, index) => [entity.id, index]))
      return {
        layers: layerNames,
        // 阶段 2：图纸单位（DXF $INSUNITS）是文档数据，随保存写回头部。
        // `undefined` = 文件没声明（不写该变量）；0 = 用户显式选的“无单位”。
        ...(editor.insunits === undefined ? {} : { insunits: editor.insunits }),
        // P325：颜色是文档数据，随保存写出（后端按 aci / rgb 写图层表）。
        layerColors: Array.isArray(drawing?.layerColors) ? drawing.layerColors : [],
        // 样式表 / 当前样式：随保存写回 DXF 的 DIMSTYLE / STYLE 表。
        dimStyles,
        textStyles,
        dimStyleCurrent,
        textStyleCurrent,
        entities,
        blocks: blocks.map((block) => ({
          name: block.name,
          basePoint: block.basePoint,
          ...(block.description ? { description: block.description } : {}),
          ...(block.anonymous === true ? { anonymous: true } : {}),
          entities: block.entities.map(entityPayload),
        })),
        layouts: layouts.map((layout, index) => ({
          name: layout.name,
          tabOrder: index + 1,
          paperWidth: layout.page.width,
          paperHeight: layout.page.height,
        })),
        xrefs: xrefs.map((ref) => ({
          name: ref.name,
          path: ref.path ?? ref.name,
          insertPoint: [0, 0, 0],
          scale: [1, 1, 1],
          rotation: 0,
          ...(ref.visible === false || ref.missing === true ? { unloaded: true } : {}),
        })),
        groups: groups.map((group) => ({
          name: group.name,
          ...(group.description ? { description: group.description } : {}),
          entities: group.ids
            .map((id) => indexOfId.get(id))
            .filter((index) => index !== undefined),
        })),
      }
    }

    /** 从 DXF 布局表造一个编辑器布局页（纸张尺寸未知时退回 A3）。 */
    function layoutFromDxf(raw) {
      const width = raw.paperWidth > 0 ? raw.paperWidth : DEFAULT_PAGE.width
      const height = raw.paperHeight > 0 ? raw.paperHeight : DEFAULT_PAGE.height
      const layout = createLayout(raw.name, { width, height })
      // 载入的名字不截断（24 字上限只约束新建），保持文件原样。
      layout.name = raw.name
      return layout
    }

    /** DXF VIEWPORT 图元 → 编辑器视口模型。 */
    function viewportFromDxf(entity) {
      const width = entity.width > 0 ? entity.width : 100
      const height = entity.height > 0 ? entity.height : 80
      const center = entity.points ?? []
      const cx = center[0] ?? 0
      const cy = center[1] ?? 0
      const viewHeight = entity.viewHeight > 0 ? entity.viewHeight : 0
      const scale = viewHeight > 0 ? height / viewHeight : 0
      return {
        id: entity.viewportId ?? 2,
        x: cx - width / 2,
        y: cy - height / 2,
        width,
        height,
        centerX: entity.viewCenter?.[0] ?? 0,
        centerY: entity.viewCenter?.[1] ?? 0,
        scale,
        autoFit: !(scale > 0),
      }
    }

    /** 插入的显示几何缓存（块定义变了/图元变了就重算；不写进文件）。 */
    function refreshInsertPreviews() {
      for (const entity of editor.entities) {
        if (entity.kind === 'insert') {
          // 显示 = 展开后的块几何 + 该插入的 ATTRIB 文本（只读）。
          // 属性只在显示缓存里，不进图元数据，保存/炸开仍走纯几何口径。
          entity.preview = expandInsert(entity, blocks, 0, { includeAttributes: true })
        } else if (entity.preview !== undefined) {
          delete entity.preview
        }
      }
    }

    /** 打开响应里的加载事实（DWG 只读/截断/块模式/编组导入）；旧服务端缺字段时给安全默认。 */
    function describeLoadInfo(payload) {
      const format = payload?.format === 'dwg' ? 'dwg' : 'dxf'
      const count = Array.isArray(payload?.entities) ? payload.entities.length : 0
      // 2D-B：块名清单（top-level / none 时服务端仍给），用于"未加载的块"。
      const blockCatalog = Array.isArray(payload?.blockCatalog)
        ? payload.blockCatalog
            .filter(
              (entry) =>
                entry !== null &&
                typeof entry === 'object' &&
                typeof entry.name === 'string' &&
                entry.name !== '',
            )
            .map((entry) => ({
              name: entry.name,
              entityCount: Number.isInteger(entry.entityCount) ? entry.entityCount : 0,
              referenced: entry.referenced === true,
              emitted: entry.emitted === true,
            }))
        : []
      const groupImportRaw = payload?.groupImport
      const groupImportInfo =
        groupImportRaw !== null &&
        typeof groupImportRaw === 'object' &&
        typeof groupImportRaw.total === 'number'
          ? {
              total: groupImportRaw.total,
              imported: Number.isInteger(groupImportRaw.imported) ? groupImportRaw.imported : 0,
              empty: Number.isInteger(groupImportRaw.empty) ? groupImportRaw.empty : 0,
              dangling: Number.isInteger(groupImportRaw.danglingHandles)
                ? groupImportRaw.danglingHandles
                : 0,
              unnamed: Number.isInteger(groupImportRaw.unnamed) ? groupImportRaw.unnamed : 0,
              duplicateNames: Array.isArray(groupImportRaw.duplicateNames)
                ? groupImportRaw.duplicateNames.filter((name) => typeof name === 'string')
                : [],
            }
          : null
      return {
        format,
        readOnly: payload?.readOnly === true || format === 'dwg',
        truncated: payload?.truncated === true,
        totalEntities: Number.isInteger(payload?.totalEntities) ? payload.totalEntities : count,
        emittedEntities: Number.isInteger(payload?.emittedEntities)
          ? payload.emittedEntities
          : count,
        maxEntities: Number.isInteger(payload?.maxEntities) ? payload.maxEntities : null,
        layersRequested: Array.isArray(payload?.layersRequested) ? payload.layersRequested : [],
        notice: typeof payload?.notice === 'string' ? payload.notice : null,
        // 2D-B：块模式 / 跳过的块内图元 / 块名清单 / 缺块数。
        blocksMode:
          payload?.blocksMode === 'top-level' || payload?.blocksMode === 'none'
            ? payload.blocksMode
            : 'all',
        blockEntitiesSkipped: Number.isInteger(payload?.blockEntitiesSkipped)
          ? payload.blockEntitiesSkipped
          : 0,
        blockCatalog,
        groupImport: groupImportInfo,
      }
    }

    /** 载入一份完整图纸（打开文件/首次读取共用；重置会话状态）。 */
    async function applyLoadedDrawing(payload, file = null) {
      drawing = payload
      currentFile = file
      loadInfo = describeLoadInfo(payload)
      const source = Array.isArray(payload.entities) ? payload.entities : []
      // 按 `layout` 拆成模型空间 / 图纸空间；VIEWPORT 单独抽出来变成布局的视口。
      const model = []
      const paper = []
      const viewportEntities = []
      /** 顶层 entities 下标 → 模型图元在编辑器里的序号（-1 = 不是模型图元）。 */
      const modelPosition = new Array(source.length).fill(-1)
      for (let index = 0; index < source.length; index += 1) {
        const entity = source[index]
        if (entity === null || typeof entity !== 'object') continue
        if (entity.kind === 'viewport') {
          viewportEntities.push(entity)
          continue
        }
        if (typeof entity.layout === 'string' && entity.layout !== '') {
          paper.push(entity)
          continue
        }
        modelPosition[index] = model.length
        model.push(entity)
      }

      // 打开另一张图 = 结束任何块编辑会话（旧文档的临时栈随会话一起丢弃）。
      blockEdit = null
      editor.load({ ...payload, entities: model })
      // 刚载入的图纸不是"未保存修改"：以当前栈深为基线（load 会清空命令栈）。
      savedStackSize = editor.stack.size
      editor.hiddenLayers.clear()
      layerColors.clear()
      // P325：颜色随文件来。旧文件没有 `layerColors` → 空表，用默认色板。
      // 这里同时把文档里的颜色数组规整一遍，保存时原样交回后端。
      drawing.layerColors = (Array.isArray(payload.layerColors) ? payload.layerColors : [])
        .filter(
          (entry) =>
            entry !== null &&
            typeof entry === 'object' &&
            typeof entry.name === 'string' &&
            entry.name !== '' &&
            typeof entry.rgb === 'string' &&
            /^#[0-9a-fA-F]{6}$/.test(entry.rgb),
        )
        .map((entry) => ({
          name: entry.name,
          rgb: entry.rgb.toLowerCase(),
          ...(Number.isInteger(entry.aci) && entry.aci >= 1 && entry.aci <= 255
            ? { aci: entry.aci }
            : {}),
        }))
      for (const entry of drawing.layerColors) layerColors.set(entry.name, entry.rgb)
      // 样式表：旧文件没有该字段 → 内置 Standard；当前样式缺失回退 Standard。
      dimStyles = normalizeDimStyles(payload.dimStyles)
      textStyles = normalizeTextStyles(payload.textStyles)
      dimStyleCurrent = resolveStyleName(payload.dimStyleCurrent, dimStyles)
      textStyleCurrent = resolveStyleName(payload.textStyleCurrent, textStyles)
      layerNames = []
      // Node 测试桩没有 location：裁掉这一层而不是让整次打开失败。
      let hideParam = null
      try {
        hideParam = new URLSearchParams(globalThis.location?.search ?? '').get('hide')
      } catch {
        hideParam = null
      }
      if (hideParam !== null && hideParam !== undefined) {
        for (const layer of hideParam.split(',').map((item) => item.trim()).filter(Boolean)) {
          editor.hiddenLayers.add(layer)
        }
      }
      initLayers()

      blocks = (Array.isArray(payload.blocks) ? payload.blocks : []).map((block) => ({
        name: block.name,
        basePoint: block.basePoint ?? [0, 0, 0],
        ...(block.description ? { description: block.description } : {}),
        ...(block.anonymous === true ? { anonymous: true } : {}),
        entities: Array.isArray(block.entities) ? block.entities : [],
      }))

      layouts = (Array.isArray(payload.layouts) ? payload.layouts : []).map(layoutFromDxf)
      for (const entity of viewportEntities) {
        if (typeof entity.layout !== 'string') continue
        const layout = layouts.find((page) => page.name === entity.layout)
        if (layout === undefined) continue
        layout.viewports.push(viewportFromDxf(entity))
      }
      paperEntities = paper

      const mappedGroups = (Array.isArray(payload.groups) ? payload.groups : [])
        .map((group) => {
          const ids = []
          for (const index of group.entities ?? []) {
            const position = modelPosition[index]
            if (position === undefined || position < 0) continue
            const entity = editor.entities[position]
            if (entity !== undefined) ids.push(entity.id)
          }
          return {
            name: typeof group?.name === 'string' ? group.name : '',
            ...(typeof group?.description === 'string' && group.description !== ''
              ? { description: group.description }
              : {}),
            ids,
          }
        })
        .filter((group) => group.name !== '')
      // 2D-B：组名冲突/悬空句柄/空组要可读，不能静默；同名组保留第一个。
      const report = importGroupReport(mappedGroups)
      groups = report === null ? [] : report.groups
      groupImport =
        report === null
          ? null
          : {
              total: report.total,
              imported: report.imported,
              empty: report.empty,
              dangling: report.dangling,
              unnamed: report.unnamed,
              duplicateNames: report.duplicateNames,
            }

      // 外部参照：先登记记录，再按图纸目录里的文件名真实读取；缺失只标 missing。
      xrefs = []
      for (const raw of Array.isArray(payload.xrefs) ? payload.xrefs : []) {
        const format = draftFileFormat(raw.path ?? raw.name)
        const ref = {
          id: `xref-${++xrefSequence}`,
          name: raw.name,
          path: raw.path ?? raw.name,
          entities: [],
          blocks: [],
          layers: [],
          mtime: null,
          missing: false,
          visible: true,
          // 参照文件的格式/只读/截断事实（DWG 参照与主图同一套策略）。
          format,
          readOnly: format === 'dwg',
          truncated: false,
          totalEntities: null,
          emittedEntities: null,
          maxEntities: null,
          layersRequested: [],
          notice: null,
        }
        xrefs.push(ref)
        if (raw.unloaded === true) {
          ref.visible = false
          continue
        }
        const fetched = await fetchXref(baseName(ref.path) || raw.name)
        if (fetched.ok === true) {
          applyXrefPayload(ref, fetched.payload)
        } else {
          ref.missing = true
          ref.visible = false
          emitMessage('error', t("cad.viewport.external-reference-p0-is-missing-p1", { p0: String(raw.name), p1: String(fetched.message) }))
        }
      }
      xrefSequence = Math.max(xrefSequence, xrefs.length)

      // 2D-B：块定义表与顶层 INSERT 都就绪后再算"未加载的块"。
      refreshMissingBlocks()
      refreshInsertPreviews()
      space = 'model'
      selectedViewportId = null
      clipboard = []
      pendingText = null
      session?.cancel()
      pending.id = null
      setTool('select')
      fit()
      try {
        window.dispatchEvent(new CustomEvent('bio:draft-loaded', { detail: payload }))
      } catch {
        // Node 测试/老环境没有 CustomEvent：面板靠 state 事件刷新
      }
    }

    /**
     * 打开图纸。
     *
     * `options` 是**可选**的加载策略（DWG 才有意义）：`layers` 先加载指定图层，
     * `maxEntities` 覆盖默认 20 万（`0` = 全量），`backgroundFullIndex` 首屏后
     * 继续全量建索引。DXF 走 wasm，这些参数被服务端忽略。
     */
    async function openFile(name, options = {}) {
      try {
        const source =
          options.source !== null &&
          typeof options.source === 'object' &&
          (options.source.kind === 'path' || options.source.kind === 'upload')
            ? options.source
            : null
        const body = source === null ? { name } : { name, source }
        if (Array.isArray(options.layers) && options.layers.length > 0) {
          body.layers = options.layers
        }
        if (Number.isInteger(options.maxEntities)) body.maxEntities = options.maxEntities
        if (options.backgroundFullIndex === true) body.backgroundFullIndex = true
        // 2D-B：块模式与编组开关显式传给服务端（缺省由服务端按文件大小决定）。
        if (
          options.blocksMode === 'all' ||
          options.blocksMode === 'top-level' ||
          options.blocksMode === 'none'
        ) {
          body.blocksMode = options.blocksMode
        }
        if (typeof options.groups === 'boolean') body.groups = options.groups
        const response = await fetch('/api/draft/open', {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify(body),
        })
        const payload = await response.json().catch(() => ({}))
        if (!response.ok) {
          return { ok: false, message: payload.error ?? t("cad.viewport.open-failed-http-p0", { p0: String(response.status) }) }
        }
        await applyLoadedDrawing(payload, {
          name: payload.name ?? name,
          path: payload.path ?? null,
          ...(source === null ? {} : { local: source.kind === 'path' }),
        })
        const truncation = draftLoadNotice(loadInfo)
        const details = [truncation, loadInfo?.notice].filter(
          (text) => typeof text === 'string' && text !== '',
        )
        // 2D-B：缺块 / 编组导入异常必须可读（命令栏提示，不弹阻塞对话框）。
        const warnings = draftImportWarnings()
        const message =
          t("cad.viewport.opened-p0", { p0: String(payload.path ?? name) }) +
          (details.length === 0 ? '' : ` ${details.join(' ')}`) +
          (warnings.length === 0 ? '' : ` ${warnings.join(t('cad.list.semicolon'))}`)
        emitMessage(
          loadInfo?.truncated === true || warnings.length > 0 ? 'warn' : 'info',
          message,
        )
        return {
          ok: true,
          message,
          path: payload.path ?? null,
          name: payload.name ?? name,
          format: loadInfo?.format ?? null,
          readOnly: loadInfo?.readOnly === true,
          truncated: loadInfo?.truncated === true,
          totalEntities: loadInfo?.totalEntities ?? null,
          emittedEntities: loadInfo?.emittedEntities ?? null,
          blocksMode: loadInfo?.blocksMode ?? 'all',
          missingBlocks: getMissingBlocks().length,
          groupCount: groups.length,
          warnings,
        }
      } catch (failure) {
        return { ok: false, message: t("cad.viewport.open-failed-p0", { p0: String(failure.message) }) }
      }
    }

    /** 当前图纸自上次打开/保存以来是否有编辑（画布状态栏的「● 未保存」）。 */
    function isDirty() {
      return savedStackSize !== editor.stack.size
    }

    /** 把服务端给的 DXF 字节写成浏览器下载（导出 / 下载态保存共用）。 */
    function downloadDxfBytes(bytes, fileName) {
      const blob = new Blob([bytes], { type: 'application/dxf' })
      const link = document.createElement('a')
      link.href = URL.createObjectURL(blob)
      link.download = fileName
      link.click()
      setTimeout(() => URL.revokeObjectURL(link.href), 1000)
    }

    /** base64 → 字节（`/api/draft/save` 的 `data`）；非法输入返回 `undefined`。 */
    function bytesOfBase64(text) {
      if (typeof text !== 'string' || text === '') return undefined
      try {
        const binary = atob(text)
        const bytes = new Uint8Array(binary.length)
        for (let index = 0; index < binary.length; index += 1) bytes[index] = binary.charCodeAt(index)
        return bytes
      } catch {
        return undefined
      }
    }

    /** 路径最后一段（服务端返回的 savedPath → 文件显示名）。 */
    function baseNameOf(path) {
      const parts = String(path).split(/[\\/]+/u).filter((part) => part !== '')
      return parts.length === 0 ? String(path) : parts[parts.length - 1]
    }

    async function saveFile() {
      if (currentFile === null || typeof currentFile.name !== 'string') {
        return { ok: false, message: t("cad.viewport.the-current-drawing-does-not-have-a-file-path-pl") }
      }
      // M2：从本机路径打开/另存为的图纸 → 直接写回该路径（不再复制一份到图纸目录）。
      if (
        currentFile.local === true &&
        typeof currentFile.path === 'string' &&
        currentFile.path !== ''
      ) {
        return saveTo(currentFile.name, 'save', t("cad.viewport.saved"), {
          kind: 'path',
          path: currentFile.path,
        })
      }
      return saveTo(currentFile.name, 'save-to', t("cad.viewport.saved"))
    }

    async function saveFileAs(name) {
      const fileName = typeof name === 'string' ? name.trim() : ''
      if (fileName === '') return { ok: false, message: t("cad.dialogs.file-name-cannot-be-empty") }
      return saveTo(fileName, 'save-as', t("cad.dialogs.saved-as"))
    }

    /**
     * M2：平台「保存到本机路径 / 下载」对话框选好目标之后的另存为。
     *
     * - `path`：服务端把 DXF 原子写到该路径（roots 校验），图纸身份切过去；
     * - `download`：服务端回 `data`（base64），客户端立即下载；图纸保持
     *   "没有本机路径"的状态（下载态拿不到落盘位置）。
     *
     * @param {{kind:'path',path:string}|{kind:'download'}|null} target
     */
    async function saveFileAsToTarget(target) {
      if (target === null || typeof target !== 'object') {
        return { ok: false, message: t("cad.commands.cancelled") }
      }
      const suggested =
        currentFile !== null && typeof currentFile.name === 'string'
          ? currentFile.name
          : 'drawing.dxf'
      if (target.kind === 'path' && typeof target.path === 'string' && target.path.trim() !== '') {
        const path = target.path.trim()
        return saveTo(baseNameOf(path), 'save-as', t("cad.dialogs.saved-as"), { kind: 'path', path })
      }
      if (target.kind === 'download') {
        return saveTo(suggested, 'save-as', t("cad.viewport.copy-downloaded"), { kind: 'download' })
      }
      return { ok: false, message: t("cad.viewport.unrecognized-save-target-shape-requires-kind-pat") }
    }

    /**
     * 保存 / 另存为的 HTTP 层（M2：可选 `sink`）。
     *
     * 三种响应形状对应三个落点：
     *
     *  - `savedPath`（path sink / save-to）：图纸写在本机路径上，`currentFile`
     *    记成 `local:true`，后续 Ctrl+S 直接写回；
     *  - `data`（download sink / `/api/draft/save`）：客户端下载，**不改**
     *    `currentFile`（下载态没有本机路径）；
     *  - `path`（save-as 缺省，服务器图纸目录）：保持 M2 前的行为。
     *
     * 保存成功后 `savedStackSize` 对齐当前撤销栈深度 → 「● 未保存」清除。
     */
    async function saveTo(name, endpoint, action, sink) {
      try {
        const response = await fetch(`/api/draft/${endpoint}`, {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({
            name,
            ...drawingPayload(),
            ...(sink === undefined ? {} : { sink }),
          }),
        })
        const payload = await response.json().catch(() => ({}))
        if (!response.ok) {
          return { ok: false, message: payload.error ?? t("cad.viewport.p0-failed-http-p1", { p0: String(action), p1: String(response.status) }) }
        }
        // 保存时被回退的样式引用必须让用户看见（不能静默改成 Standard）。
        const warnings = Array.isArray(payload.warnings) ? payload.warnings : []
        for (const warning of warnings) {
          const text = typeof warning?.message === 'string' ? warning.message : String(warning)
          emitMessage('warn', text)
        }
        const warningText =
          warnings.length === 0 ? '' : t("cad.viewport.p0-style-references-have-been-rolled-back-see-th", { p0: String(warnings.length) })

        if (typeof payload.savedPath === 'string' && payload.savedPath !== '') {
          const savedName = baseNameOf(payload.savedPath)
          currentFile = { name: savedName, path: payload.savedPath, local: true }
          savedStackSize = editor.stack.size
          // 保存后「保存」按钮从"先另存为"变成可用：派发状态事件让功能区重算。
          refresh()
          emitMessage('info', t('cad.list.colon-pair', { left: String(action), right: String(payload.savedPath) }))
          return {
            ok: true,
            message: t('cad.list.colon-pair', { left: String(action), right: String(payload.savedPath) + String(warningText) }),
            path: payload.savedPath,
            name: savedName,
            warnings: warnings.length,
          }
        }

        if (typeof payload.data === 'string' && payload.data !== '') {
          const bytes = bytesOfBase64(payload.data)
          if (bytes === undefined) {
            return { ok: false, message: t("cad.viewport.p0-failed-the-bytes-returned-by-the-server-are-n", { p0: String(action) }) }
          }
          downloadDxfBytes(bytes, name)
          savedStackSize = editor.stack.size
          refresh()
          const message = t("cad.viewport.p0-download-p1", { p0: String(action), p1: String(name) })
          emitMessage('info', message)
          return {
            ok: true,
            message: `${message}${warningText}`,
            path: null,
            name,
            warnings: warnings.length,
            downloaded: true,
          }
        }

        if (typeof payload.path === 'string' && payload.path !== '') {
          currentFile = { name: payload.name ?? name, path: payload.path, local: false }
          savedStackSize = editor.stack.size
          refresh()
          emitMessage('info', t('cad.list.colon-pair', { left: String(action), right: String(payload.path) }))
          return {
            ok: true,
            message: t('cad.list.colon-pair', { left: String(action), right: String(payload.path) + String(warningText) }),
            path: payload.path,
            name: payload.name ?? name,
            warnings: warnings.length,
          }
        }

        return { ok: false, message: t("cad.viewport.p0-failed-server-response-missing-file-path-byte", { p0: String(action) }) }
      } catch (failure) {
        return { ok: false, message: t("cad.viewport.p0-failed-p1", { p0: String(action), p1: String(failure.message) }) }
      }
    }

    /* ── 命令栏提示的对外入口（dock 首屏补齐） ─────────────── */

    function commandPrompt() {
      return computePrompt()
    }

    /* ── 布局页签条（视口底部） ───────────────────────────── */

    function renderLayoutStrip() {
      layoutStrip.textContent = ''
      const modelTab = document.createElement('button')
      modelTab.type = 'button'
      modelTab.className = `bio-tab bio-cad-space-tab${space === 'model' ? ' is-active' : ''}`
      modelTab.dataset.role = 'cad-space-tab'
      modelTab.dataset.space = 'model'
      modelTab.textContent = t("cad.dialogs.model")
      modelTab.title = t("cad.viewport.model-space-edit-geometry")
      modelTab.addEventListener('click', () => setSpaceTo('model'))
      layoutStrip.append(modelTab)
      for (const layout of layouts) {
        const tab = document.createElement('button')
        tab.type = 'button'
        tab.className = `bio-tab bio-cad-space-tab${space === layout.id ? ' is-active' : ''}`
        tab.dataset.role = 'cad-space-tab'
        tab.dataset.space = layout.id
        tab.textContent = layout.name
        tab.title = t("cad.viewport.layout-p0-only-read-model-geometry-layout-does-n", { p0: String(layout.name) })
        tab.addEventListener('click', () => setSpaceTo(layout.id))
        layoutStrip.append(tab)
      }
      const add = document.createElement('button')
      add.type = 'button'
      add.className = 'bio-tab bio-cad-space-tab is-add'
      add.dataset.role = 'cad-space-add'
      add.textContent = '+'
      add.title = t("cad.commands.new-layout")
      add.addEventListener('click', () => {
        if (blockEdit !== null) {
          flashStatus(t("cad.viewport.editing-block-p0-please-save-or-cancel-before-cr", { p0: String(blockEdit.name) }))
          return
        }
        const created = createLayout('', DEFAULT_PAGE)
        layouts.push(created)
        enterSpace(created.id)
        renderLayoutStrip()
      })
      layoutStrip.append(add)
    }

    /* ── 块编辑条 ───────────────────────────────────────────── */

    /**
     * 块编辑状态的画布内提示 + 保存/取消按钮。
     *
     * 空态时整条隐藏（不占画布）；进入块编辑后 `refresh()` 会自动渲染。
     * 按钮与命令栏 `cmd:blockEditSave/Cancel` 调用同一对函数。
     */
    function renderBlockBar() {
      blockBar.textContent = ''
      if (blockEdit === null) {
        blockBar.style.display = 'none'
        return
      }
      blockBar.style.display = 'flex'
      const label = document.createElement('span')
      label.dataset.role = 'cad-block-edit-name'
      label.textContent =
        t("cad.viewport.edit-block-p0-p1-entities-deeply-nested-read-onl", { p0: String(blockEdit.name), p1: String(editor.entities.length) })
      const buttonStyle =
        'height:22px;padding:0 8px;border:1px solid var(--bio-line);' +
        'border-radius:var(--bio-radius-md);background:var(--bio-control-bg);' +
        'color:var(--bio-text);font:inherit;cursor:pointer'
      const save = document.createElement('button')
      save.type = 'button'
      save.dataset.role = 'cad-block-edit-save'
      save.textContent = t("cad.viewport.save-block")
      save.title = t("cad.viewport.save-and-then-undo-to-roll-back-the-entire-block")
      save.style.cssText = buttonStyle
      save.addEventListener('click', () => {
        const result = saveBlockEdit()
        flashStatus(resultText(result))
      })
      const cancel = document.createElement('button')
      cancel.type = 'button'
      cancel.dataset.role = 'cad-block-edit-cancel'
      cancel.textContent = t("cad.session.cancel")
      cancel.title = t("cad.commands.abandon-this-block-edit-the-document-remains-unc")
      cancel.style.cssText = buttonStyle
      cancel.addEventListener('click', () => {
        const result = cancelBlockEdit()
        flashStatus(resultText(result))
      })
      blockBar.append(label, save, cancel)
    }

    const api = {
      setHiddenLayers(hidden) {
        editor.hiddenLayers = hidden
        fit()
        refresh()
      },
      fit() {
        fit()
        draw()
      },
      /** 供工具调用方：改完图元后统一重绘（工具只碰 editor，不碰绘制）。 */
      refresh() {
        draw()
      },
      editor,
      setTool,
      /** 供测试与外部脚本：按工具点几个世界坐标点。 */
      clickWorld(points) {
        for (const [x, y] of points) {
          if (modifySession !== null) applyModifyResult(modifySession.clickPoint(x, y))
          else if (session !== null && session.segmentPick === true) pickDimensionSegment(x, y)
          else commit(session.click(x, y))
        }
        refresh()
      },
      finishDrawing() {
        if (modifySession !== null) {
          applyModifyResult(modifySession.finish())
          return
        }
        if (session === null) return
        commit(session.finish())
        refresh()
      },
      /** 供测试与外部脚本：按世界坐标打断（与工具走同一条代码路径）。 */
      breakPoints(points) {
        return runRegistered('tool:break', points)
      },
      /** 供测试与外部脚本：全部交点处批量打断（走服务端几何内核）。 */
      breakAtIntersections() {
        return runImmediate('cmd:breakIntersections')
      },
      /** 供测试与外部脚本：批量修剪（选中是目标，其余可见图元是边界）。 */
      batchTrim() {
        return runImmediate('cmd:batchTrim')
      },
      /** 供测试与外部脚本：批量延伸（选中是目标，其余可见图元是边界）。 */
      batchExtend() {
        return runImmediate('cmd:batchExtend')
      },
      /** 供测试与外部脚本：旋转选中图元（弧度，逆时针为正）。 */
      rotateSelection(angle, cx, cy) {
        const rotated = editor.rotateSelected(cx, cy, angle)
        refresh()
        return rotated
      },
      /** 供测试与外部脚本：缩放选中图元。 */
      scaleSelection(factor, cx, cy) {
        const scaled = editor.scaleSelected(cx, cy, factor)
        refresh()
        return scaled
      },
      /** 供测试与外部脚本：当前选中图元的夹点。 */
      grips() {
        return editor.grips()
      },
      /** 供测试与外部脚本：全选可见图元（Ctrl+A 的等价物）。 */
      selectAll() {
        editor.setSelection(editor.visibleEntities().map((entity) => entity.id))
        refresh()
        return editor.selection.size
      },
      /** 供测试与外部脚本：执行一个注册表命令（含开关）。 */
      runCommand(commandId) {
        handleCommand(commandId)
        return COMMANDS[commandId] === undefined ? null : { commandId }
      },
      /** 外壳功能区按钮的统一入口；返回命令是否存在（不存在不抛错）。 */
      executeCommand,
      /** 外壳功能区读的可用性/勾选快照。 */
      commandState,

      /* ── P314 对外能力（面板 / 状态栏 / 对话框 / AI 工具共用） ── */

      /** 图层快照：`{ drawing, currentLayer, entityCount, layers[] }`。 */
      layers: layerState,
      createLayer,
      setLayerVisible,
      setCurrentLayer,
      renameLayer,
      setLayerColor,
      setSelectedLayer,
      toggleSelectedLayers,
      /** 读取当前选中图元的属性（右栏面板 + AI 工具）。 */
      selectionInfo() {
        const entities = editor.selectedEntities().map((entity) => ({
          id: entity.id,
          kind: entity.kind,
          layer: entity.layer,
          points: [...entity.points],
          ...(entity.text !== undefined ? { text: entity.text } : {}),
          // 样式事实：属性面板显示 style 名并可改（标注/文字）。
          ...(entity.style !== undefined ? { style: entity.style } : {}),
          ...(entity.textHeight !== undefined ? { textHeight: entity.textHeight } : {}),
          ...(entity.widthFactor !== undefined ? { widthFactor: entity.widthFactor } : {}),
          ...(entity.oblique !== undefined ? { oblique: entity.oblique } : {}),
          // 文字排版事实（属性面板显示/编辑；TEXT 对齐、MTEXT 附着/宽度/行距）。
          ...(entity.rotation !== undefined && entity.kind !== 'insert'
            ? { rotation: entity.rotation }
            : {}),
          ...(entity.halign !== undefined ? { halign: entity.halign } : {}),
          ...(entity.valign !== undefined ? { valign: entity.valign } : {}),
          ...(Array.isArray(entity.alignmentPoint)
            ? { alignmentPoint: [...entity.alignmentPoint] }
            : {}),
          ...(entity.attachment !== undefined ? { attachment: entity.attachment } : {}),
          ...(entity.lineSpacing !== undefined ? { lineSpacing: entity.lineSpacing } : {}),
          ...(entity.direction !== undefined ? { direction: entity.direction } : {}),
          ...(entity.width !== undefined ? { width: entity.width } : {}),
          ...(entity.measurement !== undefined ? { measurement: entity.measurement } : {}),
          ...(entity.dimType !== undefined ? { dimType: entity.dimType } : {}),
          // 块插入：属性面板据此显示块名/变换/可编辑的 ATTRIB 值。
          ...(entity.kind === 'insert'
            ? {
                blockName: entity.blockName,
                ...(Array.isArray(entity.scale) ? { scale: [...entity.scale] } : {}),
                ...(Number.isFinite(entity.rotation) ? { rotation: entity.rotation } : {}),
                attributes: (Array.isArray(entity.attributes) ? entity.attributes : []).map(
                  (attribute) => ({
                    tag: typeof attribute?.tag === 'string' ? attribute.tag : '',
                    value: typeof attribute?.value === 'string' ? attribute.value : '',
                  }),
                ),
              }
            : {}),
        }))
        const group =
          entities.length > 0
            ? groups.find((item) => entities.every((entity) => item.ids.includes(entity.id)))?.name ?? null
            : null
        return { count: entities.length, entities, group }
      },
      /** 修改文字图元内容（右栏属性面板）。 */
      setTextContent(id, text) {
        const result = editor.setTextContent(id, text)
        refresh()
        return result.changed === true
          ? { ok: true, message: result.reason ?? t("cad.editor.text-modified") }
          : { ok: false, message: result.reason ?? t("cad.tooltable.failed-to-modify-text") }
      },
      /**
       * 修改文字排版（TEXT 对齐 / 字高 / 旋转 / 宽高比 / 倾斜；
       * MTEXT 附着 / 宽度 / 行距 / 旋转 / 字高）。一次撤销。
       *
       * 属性面板与 AI 工具共用；非法值整体拒绝（不静默改成别的值）。
       */
      setTextLayout(id, patch) {
        const result = editor.setTextLayout(id, patch)
        refresh()
        return result.changed === true
          ? { ok: true, message: result.reason ?? t("cad.editor.text-layout-has-been-modified") }
          : { ok: false, message: result.reason ?? t("cad.properties.failed-to-modify-text-formatting") }
      },

      /* ── 标注 / 文字样式（管理器、当前样式命令、属性面板） ── */
      /** 标注样式快照：`{ styles, current }`（另带文字样式供引用下拉）。 */
      dimStyles: dimStyleState,
      /** 文字样式快照：`{ styles, current }`。 */
      textStyles: textStyleState,
      createDimStyle,
      updateDimStyle,
      renameDimStyle,
      deleteDimStyle,
      setCurrentDimStyle,
      createTextStyle,
      updateTextStyle,
      renameTextStyle,
      deleteTextStyle,
      setCurrentTextStyle,
      /** 改单个标注/文字图元的样式名（一次撤销）。 */
      setEntityStyle,
      /** 当前样式（命令/工具会话创建新标注与文字时使用）。 */
      currentStyles,
      /** 每个样式被多少图元引用（管理器显示/删除提示用）。 */
      styleUsage(kind) {
        const isText = kind === 'text'
        const styles = isText ? textStyles : dimStyles
        const entityKind = isText ? 'text' : 'dimension'
        const counts = {}
        for (const style of styles) {
          counts[style.name] = styleUsageOf(
            [...editor.entities, ...paperEntities],
            entityKind,
            style.name,
          )
        }
        return counts
      },

      /** 布局/空间快照（布局管理器、属性面板、AI 工具）。 */
      layoutState,
      createLayout: createLayoutPage,
      renameLayout: renameLayoutPage,
      deleteLayout: deleteLayoutPage,
      createViewport: createViewportForLayout,
      updateViewport: updateViewportById,
      deleteViewport: deleteViewportById,
      selectViewport: selectViewportById,
      fitViewport: fitSelectedViewport,
      setSpace: setSpaceTo,
      toggleSpace,

      /** 剪贴板（会话内）。 */
      clipboardCopy,
      clipboardCut,
      clipboardPaste,
      /** 块（DXF BLOCK / INSERT / 炸开）。 */
      blocks: blockSummaries,
      createBlock,
      insertBlock,
      explodeBlockSelection,
      /** 块管理器（含匿名块与引用计数；管理器对话框读它）。 */
      blockRows: blockRowsState,
      /** 2D-B：未加载的块（按真实 INSERT 引用扫描）。 */
      missingBlocks: getMissingBlocks,
      /** 2D-B：按需加载块定义（POST /api/draft/blocks，一条撤销）。 */
      loadBlocks,
      insertBlockAtViewCenter,
      renameBlock,
      deleteBlock,
      redefineBlock,
      purgeAnonymousBlocks,
      selectBlockInserts,
      /** 块编辑（隔离一层定义；保存后所有插入联动更新）。 */
      enterBlockEdit,
      editSelectedBlock,
      saveBlockEdit,
      cancelBlockEdit,
      /** 块属性值写回（文档数据；一次撤销可还原）。 */
      setInsertAttributeValue(id, tag, value) {
        const result = editor.setAttributeValue(id, tag, value)
        if (result.changed === true) {
          refresh()
          return { ok: true, message: result.reason ?? t("cad.editor.block-properties-modified") }
        }
        return { ok: false, message: result.reason ?? t("cad.properties.failed-to-modify-block-properties") }
      },
      /** 布局导出（真实 DXF，含 LAYOUT / VIEWPORT）。 */
      exportLayout,
      /** 编组（DXF GROUP，随保存写出）。 */
      groups: groupSummaries,
      /** 2D-B：编组导入报告（冲突/悬空句柄/空组）；没有编组时为 null。 */
      groupImportInfo: () => groupImport,
      createGroup,
      selectGroup,
      ungroup,
      /** 外部参照（真实文件引用）。 */
      xrefs: xrefSummaries,
      attachXref,
      reloadXref,
      reloadAllXrefs,
      setXrefVisible,
      setAllXrefsVisible,
      detachXref,
      bindXref,
      /** 文件读写（真实路径；失败原文返回）。 */
      openFile,
      saveFile,
      saveFileAs,
      /** M2：平台保存目标（本机路径 / 下载）选好之后的另存为。 */
      saveFileAsToTarget,
      /** 视图与模型范围快照（验收/调试用于选可见点；业务不用）。 */
      viewInfo() {
        return {
          bbox: modelBounds(),
          view: { scale: view.scale, offsetX: view.offsetX, offsetY: view.offsetY },
          layoutView: { ...layoutView },
          canvas: { width: width(), height: height() },
        }
      },
      /**
       * 世界/纸面坐标 → 页面 CSS 坐标（画布左上角为 0,0 的屏幕位置）。
       *
       * 验收脚本与外部调试用它把"图纸点"变成真实鼠标点击；业务代码不用它。
       */
      worldToScreen(x, y) {
        const [screenX, screenY] = spaceToScreen(x, y)
        const rect = canvas.getBoundingClientRect?.() ?? { left: 0, top: 0 }
        return { x: rect.left + screenX, y: rect.top + screenY }
      },
      /**
       * 供验收脚本/测试：画布与十字光标覆盖层元素。
       *
       * 真实鼠标事件要派发到 `canvasElement()`；覆盖层只用于断言
       * 「pointer-events:none」「离开隐藏」这类 DOM 事实，不参与业务。
       */
      canvasElement() {
        return canvas
      },
      crosshairElement() {
        return crosshairLayer
      },
      /** 供验收脚本/测试：动态输入 HUD 气泡（只读叠层，不参与主画布像素）。 */
      dynamicInputElement() {
        return dynamicInput
      },
      /** 供验收脚本/测试：框选待定 / 橡皮筋 / 十字光标状态快照。 */
      selectionState() {
        return {
          pending: boxAnchor !== null,
          box:
            selectionBox === null
              ? null
              : {
                  minX: selectionBox.minX,
                  minY: selectionBox.minY,
                  maxX: selectionBox.maxX,
                  maxY: selectionBox.maxY,
                },
          mode: selectionBox === null ? null : selectionCrossing ? 'crossing' : 'window',
          additive: boxAnchor?.additive === true,
          crosshair: {
            visible: cursorInside,
            x: cursorPoint.x,
            y: cursorPoint.y,
            pickBox: CROSSHAIR_PICKBOX,
          },
        }
      },
      /** 命令栏入口：dock 标签与 AI 工具共用。 */
      commandPrompt,
      runCommandLine,
      cancelCommand,
      backspaceCommand,
      /** 捕捉/正交/栅格的状态栏写入（显式设值，避免"再切一次"的歧义）。 */
      setSnapEnabled(value) {
        snapEnabled = value === true
        refresh()
        return { ok: true, message: t("cad.viewport.object-captured-p0", { p0: String(snapEnabled ? t("cad.commands.open") : t("cad.dialogs.close")) }) }
      },
      setSnapOption(key, value) {
        if (!(key in snapOptions)) return { ok: false, message: t("cad.viewport.unknown-capture-item-p0", { p0: String(key) }) }
        snapOptions[key] = value === true
        refresh()
        return { ok: true, message: t("cad.viewport.capture-item-p0-already-p1", { p0: String(key), p1: String(value === true ? t("cad.commands.open") : t("cad.dialogs.close")) }) }
      },
      setOrtho(value) {
        orthoEnabled = value === true
        emitMessage('info', t("cad.viewport.ortho-p0", { p0: String(orthoEnabled ? t("cad.tooltable.on") : t("cad.tooltable.off")) }))
        refresh()
        return { ok: true, message: t("cad.viewport.ortho-p0-2", { p0: String(orthoEnabled ? t("cad.commands.open") : t("cad.dialogs.close")) }) }
      },
      setGrid(value) {
        gridEnabled = value === true
        refresh()
        return { ok: true, message: t("cad.viewport.grid-p0", { p0: String(gridEnabled ? t("cad.commands.open") : t("cad.dialogs.close")) }) }
      },
      /** 动态输入 HUD 开关（状态栏/验收脚本共用）；关闭只影响气泡，不影响命令输入。 */
      setDynamicInput(value) {
        dynamicInputEnabled = value === true
        writeDynamicInputPreference(dynamicInputStorage, dynamicInputEnabled)
        emitMessage('info', t("cad.viewport.dynamic-input-p0", { p0: String(dynamicInputEnabled ? t("cad.tooltable.on") : t("cad.tooltable.off")) }))
        refresh()
        return {
          ok: true,
          message: t("cad.viewport.dynamic-input-has-been-p0", { p0: String(dynamicInputEnabled ? t("cad.commands.open") : t("cad.dialogs.close")) }),
        }
      },
      /** 标注/测量构造器（AI 工具与命令共用同一份几何）。 */
      annotate: {
        buildLinearDimension,
        buildAlignedDimension: (options) =>
          buildLinearDimension({ ...options, aligned: true }),
        buildRadiusDimension,
        buildDiameterDimension,
        buildAngularDimension,
        buildLeader,
        buildText,
      },

      /** 供测试与外部脚本：当前交互状态快照。 */
      state() {
        return {
          tool,
          snapEnabled,
          orthoEnabled,
          gridEnabled,
          dynamicInputEnabled,
          selected: editor.selection.size,
        }
      },
      /** 供测试与外部脚本：环形阵列选中图元（绕 (cx, cy)）。 */
      arrayPolarSelection(count, angle, cx, cy) {
        return editor.arrayPolarSelected(cx, cy, count, angle)
      },
      /** 供测试与外部脚本：按当前参数阵列选中图元。 */
      arraySelection() {
        return editor.arraySelected(
          params.arrayRows,
          params.arrayCols,
          params.arrayStepX,
          params.arrayStepY,
        )
      },
      /** 供测试与外部脚本：在 (x, y) 处修剪（与工具走同一条代码路径）。 */
      trim(x, y) {
        return runRegistered('tool:trim', { x, y })
      },
      /** 供测试与外部脚本：在 (x, y) 处延伸（与工具走同一条代码路径）。 */
      extend(x, y) {
        return runRegistered('tool:extend', { x, y })
      },
      explodeSelected() {
        const targets = editor.entities.filter(
          (entity) => editor.selection.has(entity.id) && entity.kind === 'polyline',
        )
        let total = 0
        for (const entity of targets) total += editor.explode(entity.id)
        refresh()
        return total
      },
      /**
       * 按世界坐标矩形选择（与鼠标框选走同一条代码路径）。
       *
       * @returns `{ mode, count }`
       */
      selectByWorldRect(x1, y1, x2, y2, additive = false) {
        const rect = rectFromPoints(x1, y1, x2, y2)
        const mode = selectionMode(x1, x2)
        const ids = selectInRect(editor.visibleEntities(), rect, mode)
        if (additive) editor.addSelection(ids)
        else editor.setSelection(ids)
        flashStatus(t("cad.viewport.p0-select-p1-entities", { p0: String(mode === 'window' ? t("cad.viewport.window-selection") : t("cad.viewport.crossing-selection")), p1: String(ids.length) }))
        refresh()
        return { mode, count: ids.length }
      },
      addLine(x1, y1, x2, y2) {
        editor.addLine(x1, y1, x2, y2, editor.inkLayer)
        refresh()
      },
      undo() {
        if (editor.undo()) refresh()
      },
      redo() {
        if (editor.redo()) refresh()
      },
      selectByIndex(index) {
        editor.select(editor.entities[index]?.id ?? null)
      },
      deleteSelected() {
        if (editor.deleteSelected() > 0) refresh()
      },
      async exportDxf() {
        const response = await fetch('/api/draft/save', {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          // 与「导出 DXF」命令同一份载荷：样式表/当前样式/块/布局都写进文件。
          body: JSON.stringify(drawingPayload()),
        })
        const payload = await response.json()
        if (!response.ok) throw new Error(payload.error ?? t("cad.viewport.export-failed"))
        return payload
      },
    }
    window.__draftViewportApi = api

    // 圆角半径 / 倒角距离来自宿主设置（可选）：取不到就保持 0（只收角）
    fetch('/api/settings')
      .then((response) => (response.ok ? response.json() : null))
      .then((payload) => {
        if (payload === null || !Array.isArray(payload.entries)) return
        for (const entry of payload.entries) {
          const value = entry.value ?? {}
          if (typeof value.filletRadius === 'number') params.filletRadius = value.filletRadius
          if (typeof value.chamferDistance === 'number') {
            params.chamferDistance = value.chamferDistance
          }
          if (typeof value.scaleFactor === 'number') params.scaleFactor = value.scaleFactor
          if (typeof value.divideSegments === 'number') params.divideSegments = value.divideSegments
          if (typeof value.measureDistance === 'number') {
            params.measureDistance = value.measureDistance
          }
          if (typeof value.arrayRows === 'number') params.arrayRows = value.arrayRows
          if (typeof value.arrayCols === 'number') params.arrayCols = value.arrayCols
          if (typeof value.arrayStepX === 'number') params.arrayStepX = value.arrayStepX
          if (typeof value.arrayStepY === 'number') params.arrayStepY = value.arrayStepY
        }
      })
      .catch(() => {})

    // 首屏状态：setTool('select') 内部会 refresh()，派发第一次状态事件，
    // 外壳功能区的勾选/可用性因此与视口实际开关一致（不需要在这里逐个 setToggle）。
    setTool('select')

    fetch('/api/draft?name=plan')
      .then(async (response) => {
        if (!response.ok) {
          const payload = await response.json().catch(() => ({}))
          throw new Error(payload.error ?? t("cad.viewport.failed-to-read-drawing-http-p0", { p0: String(response.status) }))
        }
        return response.json()
      })
      .then((payload) => {
        // 首屏图纸（夹具）没有可写回的文件路径：currentFile = null，
        // 「保存」会提示先「另存为」——不猜一个不存在的路径。
        applyLoadedDrawing(payload, null)
      })
      .catch((failure) => {
        error = t("cad.viewport.drawing-loading-failed-p0", { p0: String(failure.message) })
        draw()
        window.dispatchEvent(new CustomEvent('bio:draft-failed', { detail: String(failure.message) }))
      })

    resizeBackingStores()
    setTool('select')

    return () => {
      observer.disconnect()
      unsubscribe()
      clearTimeout(statusTimer)
      window.removeEventListener('keydown', onKeyDown)
      window.removeEventListener(COMMAND_INPUT_EVENT, onCommandInput)
      window.removeEventListener('resize', onWindowResize)
      canvas.removeEventListener('pointerdown', onPointerDown)
      canvas.removeEventListener('pointermove', onPointerMove)
      canvas.removeEventListener('pointerup', onPointerUp)
      canvas.removeEventListener('pointerenter', onPointerEnter)
      canvas.removeEventListener('pointerleave', onPointerLeave)
      canvas.removeEventListener('dblclick', onDoubleClick)
      canvas.removeEventListener('wheel', onWheel)
      canvas.removeEventListener('contextmenu', onContextMenu)
      contextMenu.dispose()
      if (window.__draftViewportApi === api) window.__draftViewportApi = undefined
      // 视口没了：让外壳按钮立刻变成"视口尚未就绪"（而不是留着一组对旧视口
      // 有效的按钮）。派发放在清空 __draftViewportApi 之后。
      notifyStateChanged()
      wrapper.remove()
    }
  },
}
