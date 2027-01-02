/**
 * CAD 插件的客户端模块。
 *
 * 提供图纸视口（主屏）、**图层**（左栏）与**图元属性**（右栏）三块 UI，
 * 以及 AutoCAD 风格的三个功能区页签（开始 / 布局 / 注释）与文件页按钮。
 * 它是**基线 bundle 的一部分**，因此每个装了 CAD 的 profile 都会加载它（ADR-0012）。
 *
 * ## 工具注册（P1）
 *
 * CAD 客户端工具统一经 `api.tools.register` 声明，`__draftTools` 只是从注册表
 * **派生**的兼容视图（旧 AI 面板 / 脚本仍能读）。注册与视口实例解耦：
 *
 *  - 工具清单在 `apply()` 时就完整（AI 面板不必等图纸装载完才看得见工具）；
 *  - 执行时才解析"当前视口"，换工作区重挂面板后自动指向新 editor。
 *
 * 视口不存在时调用工具会得到一条**可操作**的错误（"图纸视口尚未就绪"），
 * 而不是 `Cannot read properties of undefined`。
 *
 * ## 功能区（P90 → P314）
 *
 * CAD 的 AutoCAD 风格按钮注册进**平台外壳顶部唯一的功能区**：
 * 「开始」（绘图/修改/图层/块/组/特性/剪贴板/视图）、「布局」（布局/视口/空间）、
 * 「注释」（标注/文字/引线）；文件页追加「图纸」（打开/保存/另存为/导出）与
 * 「外部参照」（附着/管理/重载/卸载）两组。每个按钮的 `run` 调视口
 * `executeCommand()`，`checked`/`enabled` 读视口的 `commandState()`。
 * 视口状态变化派发 `bio:draft-state-change`，这里转成 `api.refreshRibbon()`。
 *
 * 捕捉/正交/栅格/空间改到**状态栏**（AutoCAD 的 F3/F7/F8 位置）：
 * 点「捕捉」弹出捕捉项清单，点开关即生效。
 *
 * ## 底部命令标签（P314 → P342）
 *
 * 2D **不再自己注册** dock tab：P342 起注册权收归 `bio-plugin-command`，
 * 本插件只向 `api.commands` 注册 `CommandProvider`（见
 * `client/command-provider.js`）。这样 2D/3D 不会争同一个 `command` key，
 * 也保证没有 provider 时不会留下空标签。历史/逐步提示/坐标输入仍由视口
 * 事件桥驱动，视口敲普通字符仍自动切到命令标签；没有命令服务的旧宿主
 * 退化为功能区/快捷键，不再画一条假命令栏。
 */
import { t } from '@building-in-one/bio-i18n'

import {
  CAD_COMMAND_DOCK_STYLES,
  createCadCommandProvider,
} from './command-provider.js'
import {
  CAD_DIALOG_STYLES,
  openBlockManagerDialog,
  openDimStyleCurrent,
  openDimStyleManager,
  openFileOpenDialog,
  openGroupManagerDialog,
  openLayoutManagerDialog,
  openSaveAsDialog,
  openTextStyleCurrent,
  openTextStyleManager,
  openXrefAttachDialog,
  openXrefManagerDialog,
  promptViewportScale,
} from './dialogs.js'
import {
  DRAFT_LAYERS_STYLES,
  createDraftLayersPanel,
} from './layers.js'
import {
  DRAFT_PROPERTIES_STYLES,
  createDraftPropertiesPanel,
} from './properties.js'
import {
  CAD_RIBBON_TABS,
  cadRibbonAllowed,
  createCadRibbonCommands,
} from './ribbon-commands.js'
import {
  BIO_SELECTION_SERVICE_ID,
  createSelectionService,
} from './selection-service.js'
import {
  CAD_STATUS_STYLES,
  createCadStatusItems,
} from './status.js'
import { createToolBridge } from './tool-bridge.js'
import { draftViewportPanel } from './viewport.js'

/** 全部客户端样式一次注入（token-only；每个面板只带自己的类）。 */
const CAD_STYLES = [
  DRAFT_LAYERS_STYLES,
  DRAFT_PROPERTIES_STYLES,
  CAD_STATUS_STYLES,
  CAD_COMMAND_DOCK_STYLES,
  CAD_DIALOG_STYLES,
  /* 布局页签条：视口面板底部（viewport.js 用类名，不写内联样式）。
   * 标签按钮的度量/激活态由 bio-ui 的共享 `.bio-tab` 给；这里只描述条本身。 */
  `.bio-cad-space-strip {
    flex: 0 0 auto;
    box-sizing: border-box;
    height: 29px;
    padding: 0 var(--bio-space-2);
    border-top: 1px solid var(--bio-line);
    background: var(--bio-panel);
    overflow-x: auto;
  }`,
].join('\n')

/** 取当前视口；没有就返回 undefined（工具调用时再报明确错误）。 */
function currentViewport() {
  return window.__draftViewportApi ?? null
}

/**
 * 惰性视口 api：工具执行体只碰 `editor` / `state()` / `refresh()` / `fit()`，
 * 每次通过代理解析到**当前**视口，所以桥只需建一次。
 */
function lazyViewportApi() {
  return new Proxy(
    {},
    {
      get(_target, property) {
        const viewport = currentViewport()
        if (viewport === null) {
          throw new Error(t("cad.index.the-drawing-viewport-is-not-ready-yet-please-ope"))
        }
        const value = viewport[property]
        return typeof value === 'function' ? value.bind(viewport) : value
      },
    },
  )
}

export default {
  id: 'bio-plugin-cad',
  apply(api) {
    // 样式只注入一次：面板/弹出层/命令标签都靠这些类，不再写内联样式。
    const disposeStyles = api.injectStylesOnce?.('bio-plugin-cad.styles', CAD_STYLES) ?? (() => {})

    const disposers = [
      disposeStyles,
      api.registerPanel(draftViewportPanel),
      api.registerPanel(createDraftLayersPanel(api)),
      api.registerPanel(createDraftPropertiesPanel()),
    ]

    // ── 选择服务 `bio.selection.v1`（生产者侧）──────────────────
    //
    // 三维/结构插件各发布自己的选择，AI 助手经 `PluginServices` 统一消费
    // （见 docs/selection-service.md）。这里只发布"当前用户选择"，不发布空壳：
    // 换工作区时视口会重挂，`getEditor` 每次现取 `window.__draftViewportApi`。
    //
    // 驱动：视口每次状态变化（选择/撤销栈/当前工具/图纸装载）都会派发
    // `bio:draft-state-change`（client/viewport.js 的 notifyStateChanged），
    // 监听后交给服务做"同值不重复"的通知。
    const selectionService = createSelectionService({
      getEditor: () =>
        typeof window === 'undefined' ? null : (window.__draftViewportApi?.editor ?? null),
    })
    const selectionServices = api.services
    const canProvideSelection =
      selectionServices !== undefined &&
      selectionServices !== null &&
      typeof selectionServices.provide === 'function'
    if (canProvideSelection) {
      let disposeSelectionService = null
      try {
        disposeSelectionService = selectionServices.provide(
          BIO_SELECTION_SERVICE_ID,
          selectionService,
        )
      } catch (error) {
        // 同 id 被别的插件占用 / 注册表坏了：如实告警，不假装已发布。
        api.notify?.(
          t("cad.index.2d-selection-service-p0-failed-to-publish-p1", { p0: String(BIO_SELECTION_SERVICE_ID), p1: String(error instanceof Error ? error.message : String(error)) }),
          'error',
        )
      }
      if (disposeSelectionService === null) {
        selectionService.dispose()
      } else {
        disposers.push(disposeSelectionService)
        if (typeof window !== 'undefined' && typeof window.addEventListener === 'function') {
          const onSelectionChanged = () => selectionService.notifyChanged()
          window.addEventListener('bio:draft-state-change', onSelectionChanged)
          disposers.push(() => {
            window.removeEventListener('bio:draft-state-change', onSelectionChanged)
            selectionService.dispose()
          })
        } else {
          // 没有 window（SSR/测试替身）：服务仍可被 `get()`，但收不到事件。
          disposers.push(() => selectionService.dispose())
        }
      }
    } else {
      // 旧宿主：面板/命令/绘图照旧，只是别的插件拿不到二维选择。
      api.notify?.(
        t("cad.index.host-has-no-api-services-old-host-2d-selection-s") +
          t("cad.index.drawing-and-selection-still-work-the-ai-assistan"),
        'warn',
      )
      selectionService.dispose()
    }

    // ── 功能区：CAD 命令注册进平台外壳（唯一一条 ribbon）──────
    if (
      typeof api.registerRibbonTab === 'function' &&
      typeof api.registerRibbonCommand === 'function'
    ) {
      if (cadRibbonAllowed(api.profile)) {
        const offTabs = CAD_RIBBON_TABS.map((tab) => api.registerRibbonTab(tab))
        const offCommands = createCadRibbonCommands({
          viewportOf: () => window.__draftViewportApi ?? null,
          notify: (message) => api.notify(message, 'error'),
        }).map((command) => api.registerRibbonCommand(command))
        const onStateChange = () => api.refreshRibbon?.()
        window.addEventListener('bio:draft-state-change', onStateChange)
        disposers.push(() => {
          window.removeEventListener('bio:draft-state-change', onStateChange)
          for (const off of offCommands) off()
          for (const off of offTabs) off()
        })
      }
      // 结构 profile：主面板是结构工作台，CAD 视口不是主工作区，因此不把
      // AutoCAD 页签塞进结构功能区（cadRibbonAllowed 的注释有完整理由）。
    } else {
      // 老宿主没有外壳功能区：不静默失败，说明哪些入口仍然可用。
      console.warn(`[cad] ${t('cad.ribbon.error.host')}`)
    }

    // ── 状态栏：捕捉（弹出项）/ 正交 / 栅格 / 空间 ─────────────
    if (typeof api.registerStatusItem === 'function') {
      const items = createCadStatusItems({
        viewportOf: () => window.__draftViewportApi ?? null,
        notify: (message, kind) => api.notify(message, kind ?? 'error'),
      })
      const handles = items.map((item) => api.registerStatusItem(item))
      const onStateChange = () => {
        for (const handle of handles) handle.update()
      }
      window.addEventListener('bio:draft-state-change', onStateChange)
      disposers.push(() => {
        window.removeEventListener('bio:draft-state-change', onStateChange)
        for (const handle of handles) handle.dispose?.()
      })
    }

    // ── 命令运行时：只注册 provider；「命令」标签由 bio-plugin-command 注册 ──
    //
    // P342：注册权收归薄插件，2D 不再自己 registerDockTab（否则与 3D 的
    // command key 冲突）。provider 只暴露命令表/解析/执行/取消与 dock
    // 呈现元数据，真正的执行仍是 `viewport.runCommandLine`。
    //
    // P346：`?` 帮助与 Tab 补全都走宿主命令服务（内容来自 bio-command 注册表），
    // provider 只提供命令元数据；键位说明也由服务统一提供。
    const commandService =
      api.commands !== undefined && api.commands !== null ? api.commands : null
    const commandProvider = createCadCommandProvider({
      viewportOf: () => window.__draftViewportApi ?? null,
      notify: (message) => api.notify(message, 'error'),
      help: (query) =>
        typeof commandService?.help === 'function'
          ? commandService.help('bio-plugin-cad', query)
          : null,
      keymapText:
        typeof commandService?.keymap === 'function' ? commandService.keymap() : '',
    })
    if (commandService !== null && typeof commandService.registerProvider === 'function') {
      disposers.push(commandService.registerProvider(commandProvider))
    } else {
      // 缺少宿主命令服务时**不**偷偷回退到自注册标签：那会重新引入重复 tab
      // 的所有权问题。明确说明缺哪个插件，命令仍可用视口快捷键/右键菜单。
      console.warn(
        '[cad] 宿主没有 api.commands（bio-plugin-command 未装配）：二维命令坞不可用；' +
          '绘图命令仍可用功能区/快捷键。',
      )
    }

    // ── 对话框 / 面板入口（命令注册表通过 window.__draftCadUi 调用）──
    //
    // 为什么走 window 全局而不是 Context：命令在视口面板里执行，而视口面板
    // 是纯 UI 模块（不 import 插件 facade）；`__draftViewportApi` 已经是这条
    // 约定的既有入口，这里把"插件级能力"按同一约定挂上去。
    const notify = (message, kind = 'error') => api.notify(message, kind)
    window.__draftCadUi = {
      openPanel: (panelId) => {
        try {
          api.shell.openPanel(panelId)
          return true
        } catch {
          return false
        }
      },
      prompt: (options) => api.ui?.prompt?.(options) ?? Promise.resolve(null),
      confirm: (options) => api.ui?.confirm?.(options) ?? Promise.resolve(false),
      openFileOpen: () => openFileOpenDialog(api, currentViewport()),
      openSaveAs: () => openSaveAsDialog(api, currentViewport()),
      openXrefAttach: () => openXrefAttachDialog(api, currentViewport()),
      openXrefManager: () => openXrefManagerDialog(api, currentViewport()),
      openLayoutManager: () => openLayoutManagerDialog(api, currentViewport()),
      openGroupManager: () => openGroupManagerDialog(api, currentViewport()),
      // 注释页样式（P-样式）：管理器是对话框，当前样式是下拉弹层。
      openDimStyleManager: () => openDimStyleManager(api, currentViewport()),
      openDimStyleCurrent: () => openDimStyleCurrent(api, currentViewport()),
      openTextStyleManager: () => openTextStyleManager(api, currentViewport()),
      openTextStyleCurrent: () => openTextStyleCurrent(api, currentViewport()),
      // 2D-B：`focus='missing'` 时块管理器把「未加载的块」放在最上面（命令
      // `cmd:loadBlocks` 用它，不新增 ribbon 页签）。
      openBlockManager: (focus) => openBlockManagerDialog(api, currentViewport(), focus),
      promptViewportScale: () => promptViewportScale(api, currentViewport()),
    }
    disposers.push(() => {
      if (window.__draftCadUi === window.__draftCadUi) delete window.__draftCadUi
    })

    // M3：窗口拖放 → 按统一 FileSource 打开 DXF / DWG。
    if (typeof window !== 'undefined' && typeof window.addEventListener === 'function') {
      const onFileDropped = (event) => {
        const detail = event?.detail
        if (detail === null || typeof detail !== 'object') return
        if (detail.handled === true) return
        const source = detail.source
        const fileName =
          (typeof source?.name === 'string' && source.name) ||
          (typeof detail.name === 'string' ? detail.name : '')
        if (!/\.(dxf|dwg)$/iu.test(fileName)) return
        detail.handled = true
        void (async () => {
          const viewport = currentViewport()
          if (viewport === null || typeof viewport.openFile !== 'function') {
            notify(t("cad.index.the-2d-viewport-is-not-ready-to-open-the-dragged"))
            return
          }
          const fileIO = api?.fileIO
          const wire =
            source?.kind === 'upload' &&
            fileIO !== null &&
            typeof fileIO === 'object' &&
            typeof fileIO.toSourcePayload === 'function'
              ? fileIO.toSourcePayload(source)
              : source
          if (wire === null || wire === undefined) {
            notify(t("cad.index.drag-and-drop-drawings-cannot-be-converted-to-fi"))
            return
          }
          const result = await viewport.openFile(fileName, { source: wire })
          if (result?.ok !== true) {
            notify(result?.message ?? t("cad.dialogs.open-failed"))
            return
          }
          notify(result.message ?? t("cad.viewport.opened-p0", { p0: String(fileName) }))
        })()
      }
      window.addEventListener('bio:file-dropped', onFileDropped)
      disposers.push(() => {
        if (typeof window.removeEventListener === 'function') {
          window.removeEventListener('bio:file-dropped', onFileDropped)
        }
      })
    }

    // 工具桥：模型 / 脚本改"用户眼前这张图"的入口（ADR-0016）。
    const bridge = createToolBridge(lazyViewportApi())
    const toolDisposers = bridge.list().map((tool) =>
      api.tools.register({
        name: tool.name,
        namespace: 'cad',
        title: tool.name,
        description: tool.description,
        parameters: tool.parameters,
        impact: tool.impact,
        // handler 直接返回 `runTool` 的完整结果：参数问题（issues）原样交给
        // AI 循环。确认闸门由**应用级注册表**（bio-ui 的 ClientToolRegistry）
        // 按 impact 拦一次；这里传 confirmed=true 是有意的：能走到 handler
        // 说明外层已经确认过，否则不可恢复工具会被两层闸门各拦一次、
        // 永远执行不了（P314 验收踩到过）。
        handler: (args) => bridge.call(tool.name, args, { confirmed: true }),
      }),
    )

    // 兼容层：旧消费者（AI 面板 / 脚本）读 `window.__draftTools`。
    const compat = {
      list: () => api.tools.list().filter((tool) => tool.namespace === 'cad'),
      functions: () =>
        api.tools
          .functions()
          .filter((fn) => fn.name.startsWith('cad.')),
      call: (name, args, options) => api.tools.call(name, args, options),
    }
    Object.defineProperty(window, '__draftTools', {
      configurable: true,
      get: () => compat,
    })

    // 演示：?demo=draw 依次用每种工具画一个图形（截图与回归用）
    const boxDemo = api.params.get('demo')
    if (boxDemo === 'window' || boxDemo === 'crossing') {
      let doneFor = null
      window.addEventListener('bio:draft-loaded', () => {
        const viewport = window.__draftViewportApi
        if (!viewport || viewport === doneFor) return
        if (viewport.editor.entities.length === 0) return
        doneFor = viewport
        const left = 1000
        const right = 5200
        const bottom = 3000
        const top = 6200
        const result =
          boxDemo === 'window'
            ? viewport.selectByWorldRect(left, bottom, right, top)
            : viewport.selectByWorldRect(right, bottom, left, top)
        viewport.setStatus?.(
          t("cad.viewport.p0-select-p1-entities", { p0: String(result.mode === 'window' ? t("cad.viewport.window-selection") : t("cad.viewport.crossing-selection")), p1: String(result.count) }),
        )
      })
    }

    if (api.params.get('demo') === 'explode') {
      let doneFor = null
      window.addEventListener('bio:draft-loaded', () => {
        const viewport = window.__draftViewportApi
        if (!viewport || viewport === doneFor) return
        if (viewport.editor.entities.length === 0) return
        doneFor = viewport
        viewport.setTool('polyline')
        viewport.clickWorld([
          [1500, 1500],
          [4000, 2200],
          [6500, 1500],
          [9000, 2600],
        ])
        viewport.finishDrawing()
        const polyline = viewport.editor.entities.findLast(
          (entity) => entity.kind === 'polyline',
        )
        viewport.editor.select(polyline.id)
        const segments = viewport.explodeSelected()
        window.__explodeCount = segments
        viewport.setTool('select')
      })
    }

    if (api.params.get('demo') === 'draw') {
      let doneFor = null
      window.addEventListener('bio:draft-loaded', () => {
        const viewport = window.__draftViewportApi
        if (!viewport || viewport === doneFor) return
        if (viewport.editor.entities.length === 0) return
        doneFor = viewport

        const draw = (nextTool, points) => {
          viewport.setTool(nextTool)
          viewport.clickWorld(points)
          if (nextTool === 'polyline') viewport.finishDrawing()
        }
        draw('point', [[-800, 9600]])
        draw('line', [[-1200, 9000], [4000, 9000]])
        draw('circle', [[11000, 9200], [11000, 9800]])
        draw('arc', [[6000, 8600], [7500, 9400], [9000, 8600]])
        draw('rectangle', [[-1200, 5000], [3000, 7000]])
        draw('polyline', [[6000, 5000], [7500, 6000], [9000, 5000], [10500, 6000]])
        viewport.setTool('select')
      })
    }

    return () => {
      for (const dispose of disposers) dispose()
      for (const dispose of toolDisposers) dispose()
      bridge.dispose()
      // 兼容层不能留着指向已注销工具的投影
      try {
        delete window.__draftTools
      } catch {
        // 某些环境 delete 失败（不可配置属性）：注册表已空，读取方会看到空表
      }
    }
  },
}
