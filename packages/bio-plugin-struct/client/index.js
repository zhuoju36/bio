/**
 * 结构专业插件的客户端模块。
 *
 * 只提供 3D 视口**一个面板**，并**自己管理工作区列表**——
 * 门式刚架 / 悬臂梁是结构算例，不属于应用。
 *
 * 旧「构件与截面」面板（`bio-plugin-struct.members`）按用户裁决移除：右栏
 * 「属性」段只保留工作台属性面板，组内只剩一个面板，段标题下拉自然消失。
 *
 * 旧「平衡与溯源」面板（`bio-plugin-struct.results`）按用户裁决不再注册：
 * 右栏只保留设计稿的「属性 / 分析 / 结果」三段。它独有的“整体平衡校核”
 * 没有丢——以区域贡献挂进工作台「结果」面板（见 `balance-section.js`）；
 * “溯源”信息由右栏「结果」面板承担（求解器 id/版本、耗时、输入哈希各一处）；
 * 状态栏只报耗时，不重复哈希。
 *
 * 这体现 ADR-0012：换 profile 换掉的不只是接口，还有界面。
 *
 * ## 「结果」页的变形 / 振型命令
 *
 * 用户 2026-12-05 **二次裁决**：振型也是一种变形，不再需要切换，合二为一
 * （取代同日第一次「合并成一个下拉」与 2026-11-27「变形 / 振型 / 步阶三个
 * 控件」）。结果页因此只剩两个控件：
 *
 *  - `struct.result.deformation`：一个「变形」小按钮（`view-commands.js`），
 *    勾选态覆盖变形族（`deformation` / `mode`），点击切回变形视图；
 *  - `struct.result.mode-order`：一条**统一「阶次 / 步」下拉**
 *    （`mode-commands.js`），选项同时含「变形（终态）/ 变形第 n 步」与
 *    「振型第 n 阶」，选中即切视图并设步 / 阶次。
 *
 * 两者与其它结果视图共用「结果」选项卡的「变形与模态」分组。store 内部仍保留
 * `resultView` 的 `deformation` / `mode` 区分（振型幅值归一化、着色、色标标题
 * 依赖它），这里只改 Ribbon 交互。
 *
 * ## 「视图」页真命令
 *
 * 23 条 `struct.view.*` 命令在这里注册（`view-commands.js` 只生成描述符，
 * 纯逻辑可测）。它们调用的视口能力来自 `viewportCommands` 模块级注册表——
 * 视口与 store 都在本包内，**不跨包调用**；`viewport.js` 不 import 本文件，
 * 所以 index → view-commands / viewport 是单向依赖，没有循环 import。
 * 其中「隐藏选中 / 显示上次隐藏 / 显示全部」只读写 store 的瞬态隐藏集合
 * （`hiddenMemberIds`），不经过视口；视口的 `H` / `Shift+H` / `Shift+A`
 * 与它们共用 `visibility.js` 的判据，两边不会出现两套"哪些算隐藏"的口径。
 *
 * ## 「建模」页的点画命令
 *
 * 五条 `struct.model.*`（框架 / 三角面 / 四角面 / 节点 / 连接）由
 * `model-commands.js` 生成，入口是
 * `viewportCommands.toggleDraw(mode)`：进入绘制态后按钮的**勾选槽**显示 ✓
 * （标题始终是工具名），同 id 再点退出。绘制态是视口会话态，所以由
 * `viewportCommands.onDrawModeChange` 触发注册器 sync——勾选态变化只
 * `refresh()` 功能区就地换槽，不重注册按钮。
 *
 * ## 命令反馈
 *
 * 三条通道，按"回声需不需要取消 / 是不是错误"分工：
 *
 *  - **不需要下一步的信息回执** → 与 HUD 同一行、水平居中的短回声 toast
 *    （`bio-viewport` 的 `overlay.ts`，3600ms 保持 + 250ms 淡出）：视图页命令（显示模式 / 图层 /
 *    预设 / 缩放 / 工作平面）、结果视图 / 变形按钮 / 统一阶次·步下拉、模型锁切换、显示开关。
 *    它们只是"刚才那一下生效了"，不需要撤销/取消。
 *  - **需要下一步的命令** → 画布顶部 32px 提示条（`prompt.js`）：建模点画
 *    的下一步 / 长度 / 取消，以及求解进度。
 *  - **错误 / 警告（需要用户处理）** → `api.notify(..., 'error')` 右下角通知
 *    或对话框，**不**改成 toast：一闪而过的顶部回声会被当成"没事"。
 *
 * 所有通道都拿不到视口时（还没挂载/被收掉）退回 `api.notify`，保持"命令
 * 执行了"可见，不静默成功。
 *
 * ## 跨插件信息回执
 *
 * 工作台（`bio-plugin-struct-workbench`）没有视口引用，但也要报"模型已锁定"。
 * 它派发窗口事件 `bio:struct-info`（`detail = { message, handled }`），本文件
 * 用 `listenStructInfo` 接到同一条顶部 toast；`dispose` 时摘掉监听，重挂不会
 * 重复弹。
 *
 * ## 工作平面标题
 *
 * 工作平面是**视口会话态**，不进 store；但 Ribbon 的「工作平面」按钮标题要
 * 永远显示当前平面与标高。视口通过 `viewportCommands.onWorkplaneChange`
 * 在平面真的变了时通知这里，这里重跑 `viewCommands.sync()`——注册器只在
 * **标题字符串变了**时注销重注册，不会平白重建按钮。
 */
import { createAxesAiTools } from './axes-ai-tools.js'
import { createSelectionAiTools } from './selection-ai-tools.js'
import { createAxesTransformRibbonCommands } from './axes-transform-commands.js'
import { balanceContribution } from './balance-section.js'
import { AXES_IMPORT_STYLES, openAxesImportDialog } from './axes-import-dialog.js'
import {
  AXES_EDIT_STYLES,
  createAxesRibbonCommands,
  openAxesEditDialog,
} from './axes-edit-dialog.js'
import { STRUCT_COMMAND_PROVIDER_ID, createStructCommandProvider } from './command-provider.js'
import { t } from './i18n.js'
import { createModelCommandRegistrar } from './model-commands.js'
import { createModeCommands } from './mode-commands.js'
import { createReferenceRibbonCommands } from './references-commands.js'
import {
  REFERENCE_STYLES,
  openReferenceImportDialog,
  openReferenceManagerDialog,
} from './references-dialog.js'
import { displaySettings } from './settings.js'
import { installInfoNotice, listenStructInfo } from './info.js'
import { listenResultView } from './result-view.js'
import { createLoadDisplayCommands } from './load-display-commands.js'
import { createSnapStatusItem } from './snap-status.js'
import { getResultColorProvider, subscribeResultColorProviders } from './result-color.js'
import { createStructResultViewApi, installStructResultViewApi } from './result-view-api.js'
import { createStructSelectionApi, installStructSelectionApi } from './selection-api.js'
import { installResultNotice, store } from './store.js'
import { createResultToast } from '@building-in-one/bio-viewport'
import { VIEW_COMMAND_FEEDBACK_MS, createRibbonCommandRegistrar, createResultCommands, createViewCommandRegistrar } from './view-commands.js'
import { STRUCT_AXIS_VIEWPORT_STYLES, viewportCommands, viewportPanel } from './viewport.js'

export default {
  id: 'bio-plugin-struct',
  apply(api) {
    // Phase 6：三维视口薄插件是**可选**能力声明。它缺席时本视口仍直接 import
    // `@building-in-one/bio-viewport`（库可用即可的回退），但要让日志/用户知道
    // profile 没有声明 viewport3d，避免能力标签悄悄消失。
    if (Array.isArray(api?.profile?.plugins) && !api.profile.plugins.includes('bio-plugin-viewport')) {
      const message =
        t('struct.auto.0841c7c506')
      console.warn(`[bio-plugin-struct] ${message}`)
      api.notify?.(message, 'warn')
    }
    // 结构专业的习惯：开始 → 编辑 → 视图 → 对象页签（节点/框架/…）。
    // 平台默认把「视图」排在结果之后、把「定义」排在建模之后；这里只调本
    // profile 的选项卡顺序，不影响 CAD/二维等其它 profile。
    //
    // P360：把「编辑」（平台 `define`，P357 改名）提到「视图」之前——编辑是
    // 建模时最常用的页签，放在开始页右侧、视图之前。槽位 12 落在开始(10)与
    // 视图(15)之间；对象页签仍是 31–35，顺序不受影响。
    api.shell?.ribbon?.setTabOrder?.('define', 12)
    api.shell?.ribbon?.setTabOrder?.('view', 15)
    // P357：定义页并入建模内容，专业内改名为「编辑」；平台默认标题不变。
    api.shell?.ribbon?.setTabTitle?.('define', t('struct.auto.d0f1ae0948'))
    const disposers = [
      api.registerPanel(viewportPanel),
      // 平衡校核不单独占右栏标签页：挂到工作台「结果」分区里。
      api.registerRegionContribution(balanceContribution),
    ]

    // 本插件自己的界面偏好（变形放大、原始构架显隐）
    disposers.push(api.registerSettingsSection(displaySettings))

    // ADR-0070 M2：轴线绘制态的画布光标（CSS 类，不写内联样式）。
    if (typeof api.injectStylesOnce === 'function') {
      const offStyles = api.injectStylesOnce('bio-plugin-struct.axis-draw', STRUCT_AXIS_VIEWPORT_STYLES)
      if (typeof offStyles === 'function') disposers.push(offStyles)
    }

    // 「导入轴网」对话框的样式（与 axis-draw 一样走 token 注入；插件不能新增
    // .css 文件，也不能 import bio-ui）。注入是幂等的：重挂插件不会叠加两套。
    if (typeof api.injectStylesOnce === 'function') {
      const offAxesImportStyles = api.injectStylesOnce(
        'bio-plugin-struct.axes-import',
        AXES_IMPORT_STYLES,
      )
      if (typeof offAxesImportStyles === 'function') disposers.push(offAxesImportStyles)
    }
    // 「编辑轴网」对话框的样式：与导入同一套 token 注入机制（幂等，重挂不叠加）。
    if (typeof api.injectStylesOnce === 'function') {
      const offAxesEditStyles = api.injectStylesOnce(
        'bio-plugin-struct.axes-edit',
        AXES_EDIT_STYLES,
      )
      if (typeof offAxesEditStyles === 'function') disposers.push(offAxesEditStyles)
    }
    // 「参照」导入 / 管理对话框的样式（同一套 token 注入；幂等，重挂不叠加）。
    if (typeof api.injectStylesOnce === 'function') {
      const offReferenceStyles = api.injectStylesOnce(
        'bio-plugin-struct.references',
        REFERENCE_STYLES,
      )
      if (typeof offReferenceStyles === 'function') disposers.push(offReferenceStyles)
    }

    // ── 画布顶部提示条：只留给**需要下一步/取消**的点画命令 ───────
    //
    // P7.13 起视图页命令的回执改走顶部 toast；`flash` 仍是点画命令的兜底
    // （视口未挂载 / 进入绘制态失败时的一句可读原因），带取消出口。
    let promptTimer = 0
    const idlePrompt = () => {
      clearTimeout(promptTimer)
      // 现取 prompt：1.5s 内视口可能被重挂，旧实例已经 destroy。
      viewportCommands.prompt?.idle()
    }
    const flash = (message) => {
      const prompt = viewportCommands.prompt
      if (prompt === null) {
        // 视口还没挂载（或面板被收掉）：退回平台通知，命令不能"静默成功"。
        api.notify(message)
        return
      }
      clearTimeout(promptTimer)
      prompt.command(message, { cancel: idlePrompt })
      promptTimer = setTimeout(idlePrompt, VIEW_COMMAND_FEEDBACK_MS)
    }
    /**
     * 非操作性信息回执的统一出口：有视口走顶部 toast，没有视口退回平台通知。
     *
     * 结果视图/变形·振型下拉/阶次、视图页命令、显示开关都走这里；只有"下一步还要点"
     * 的点画命令留给 `flash` 的提示条（`prompt.js`）。
     */
    const toastResult = createResultToast({
      // P318：优先平台统一 `.bio-toast` 宿主（与 `api.notify` 同一位置/队列/
      // 时长/语义色）。旧宿主没有 `api.ui.toast` 时退回视口自己的顶部回声，
      // 单测替身与未升级的宿主行为不变。
      toast: (message, tone) => {
        if (typeof api.ui?.toast === 'function' && api.ui.toast(message, tone) === true) {
          return true
        }
        return viewportCommands.toast(message, tone)
      },
      notify: (message, tone) => api.notify(message, tone),
    })
    // 「切到结果视图但没有结果」是**降级**而非失败：视图已经切过去，只是没图
    // 可画，所以用黄色警告（P160），与普通"已切换"的绿色回声区分开。
    installResultNotice((message) => toastResult(message, 'warn'))
    // 本插件自己的显示开关（settings.js）与工作台的锁回执共用这个出口。
    installInfoNotice(toastResult)

    /**
     * 「导入轴网」的唯一实现：命令 `AXIMP` 与功能区按钮都调它。
     *
     * 对话框自己拿不到 store / fetch，所以由这里注入；成功后
     * `store.refreshDocument()` 重读 `/api/struct/state`（`axesGeometry` 一起
     * 换掉），视口叠加层下一帧就出现，不另造一条刷新通道。
     */
    const openAxesImport = () => {
      try {
        const handle = openAxesImportDialog(api, {
          store,
          ...(typeof globalThis.fetch === 'function'
            ? { fetchImpl: globalThis.fetch.bind(globalThis) }
            : {}),
          notify: (message, tone) => toastResult(message, tone ?? 'info'),
          refresh: () => store.refreshDocument(),
        })
        if (handle === null) api.notify?.(t('struct.axesImport.noFacade'), 'error')
        return handle
      } catch (error) {
        api.notify?.(
          t('struct.axesImport.openFailed', {
            message: error instanceof Error ? error.message : String(error),
          }),
          'error',
        )
        return null
      }
    }

    /**
     * 「编辑轴网」的唯一实现：功能区按钮与将来的命令入口都调它。
     *
     * 与导入同一套注入：对话框拿不到 store / fetch / confirm，由这里给；保存
     * 或删除成功后 `store.refreshDocument()` 重读 `/api/struct/state`，视口
     * 叠加层下一帧就跟着变。它**不依赖** `api.commands`：命令层没装配时编辑
     * 按钮仍可用。
     */
    const openAxesEdit = () => {
      try {
        const handle = openAxesEditDialog(api, {
          store,
          ...(typeof globalThis.fetch === 'function'
            ? { fetchImpl: globalThis.fetch.bind(globalThis) }
            : {}),
          notify: (message, tone) => toastResult(message, tone ?? 'info'),
          refresh: () => store.refreshDocument(),
        })
        if (handle === null) api.notify?.(t('struct.axesEdit.noFacade'), 'error')
        return handle
      } catch (error) {
        api.notify?.(
          t('struct.axesEdit.openFailed', {
            message: error instanceof Error ? error.message : String(error),
          }),
          'error',
        )
        return null
      }
    }

    /**
     * 「导入参照」的唯一实现：功能区按钮与命令入口都调它。
     *
     * 参照是只读显示层，成功后只刷新参照清单 / 几何（`store.refreshReferences`），
     * 不重读、不修改结构文档，更不触发求解。
     */
    const openReferenceImport = () => {
      try {
        const handle = openReferenceImportDialog(api, {
          store,
          ...(typeof globalThis.fetch === 'function'
            ? { fetchImpl: globalThis.fetch.bind(globalThis) }
            : {}),
          notify: (message, tone) => toastResult(message, tone ?? 'info'),
          refresh: () => store.refreshReferences(),
        })
        if (handle === null) api.notify?.(t('struct.references.noFacade'), 'error')
        return handle
      } catch (error) {
        api.notify?.(
          t('struct.references.openFailed', {
            message: error instanceof Error ? error.message : String(error),
          }),
          'error',
        )
        return null
      }
    }

    /**
     * 「参照管理」的唯一实现：列表 / 显隐 / 颜色 / 删除。
     *
     * 同样只刷新参照通道；删除绑定文件副本也只发生在参照层，不碰结构模型。
     */
    const openReferenceManage = () => {
      try {
        const handle = openReferenceManagerDialog(api, {
          store,
          ...(typeof globalThis.fetch === 'function'
            ? { fetchImpl: globalThis.fetch.bind(globalThis) }
            : {}),
          notify: (message, tone) => toastResult(message, tone ?? 'info'),
          refresh: () => store.refreshReferences(),
        })
        if (handle === null) api.notify?.(t('struct.references.noFacade'), 'error')
        return handle
      } catch (error) {
        api.notify?.(
          t('struct.references.openFailed', {
            message: error instanceof Error ? error.message : String(error),
          }),
          'error',
        )
        return null
      }
    }

    // ── 命令运行时（ADR-0070 M2）────────────────────────────────
    //
    // 结构 profile 现在装 `bio-plugin-command`：provider 与 CAD / CAD3D 同一
    // 契约，执行仍由本插件的**视口**负责（轴线绘制状态机在 `axis-draw.js`）。
    // 没有宿主命令服务时不偷偷自注册 dock 标签：注册权归薄插件，避免重复
    // `command` key；轴线命令仍可通过将来的 Ribbon 入口复用同一视口接口。
    const commandService = api.commands ?? null
    if (
      commandService !== null &&
      typeof commandService === 'object' &&
      typeof commandService.registerProvider === 'function'
    ) {
      const commandProvider = createStructCommandProvider({
        viewportOf: () => viewportCommands,
        help: (query) =>
          typeof commandService.help === 'function' ? commandService.help('struct', query) : null,
        keymapText:
          typeof commandService.keymap === 'function' ? commandService.keymap() : '',
        notify: (message, tone) => toastResult(message, tone ?? 'info'),
        refresh: () => store.refreshDocument(),
        openImportDialog: () => openAxesImport(),
        openReferenceImport: () => openReferenceImport(),
        openReferenceManager: () => openReferenceManage(),
        selectionOf: () =>
          Array.isArray(store.selectedAxisIds) ? [...store.selectedAxisIds] : [],
      })
      const disposeCommandProvider = commandService.registerProvider(commandProvider)
      disposers.push(() => {
        try {
          commandProvider.dispose?.()
        } catch {
          // 卸载阶段不能阻止其余清理。
        }
        disposeCommandProvider()
      })
    } else {
      console.warn(
        '[bio-plugin-struct] 宿主没有 api.commands（bio-plugin-command 未装配）：' +
          '轴线命令坞不可用；AX/AXP/AXA 的视口接口仍可由功能区/脚本调用。',
      )
    }

    /**
     * ADR-0070 M3：`struct.axis_*` 客户端 AI 工具。
     *
     * 四条工具直接调工作台 HTTP 端点（客户端没有服务端轴写工具），写成功后
     * 由工具自己 `store.refreshDocument()` 让视口叠加层同拍更新。这里只做
     * **注册接线**：宿主没有 `api.tools`（旧宿主）时如实告警，轴线绘制 /
     * 编辑 / 导入全都不受影响。
     *
     * `window.__structAxisAiTools` 是验收钩子（与 `__bioSite` / `__cad3dGeo`
     * 同一约定）：真机验收要经**注册表**调用工具，而不是绕开确认 / 结果包装。
     * 它只在插件存活期间存在，卸载时摘掉。
     */
    if (
      api.tools !== undefined &&
      api.tools !== null &&
      typeof api.tools.register === 'function'
    ) {
      try {
        const axisAiTools = createAxesAiTools({ store })
        const selectionAiTools = createSelectionAiTools({ store })
        for (const tool of [...axisAiTools, ...selectionAiTools]) {
          disposers.push(api.tools.register(tool))
        }
        const win = typeof window !== 'undefined' ? window : null
        if (win !== null) {
          const axisHook = {
            toolNames: axisAiTools.map((tool) => tool.name),
            list: () =>
              api.tools.list().filter((tool) => tool.namespace === 'struct' && tool.name.startsWith('struct.axis_')),
            call: (name, args) => api.tools.call(name, args, { confirmed: true }),
          }
          win.__structAxisAiTools = axisHook
          disposers.push(() => {
            if (win.__structAxisAiTools === axisHook) delete win.__structAxisAiTools
          })
          const selectionHook = {
            toolNames: selectionAiTools.map((tool) => tool.name),
            list: () =>
              api.tools
                .list()
                .filter((tool) => selectionAiTools.some((candidate) => candidate.name === tool.name)),
            call: (name, args) => api.tools.call(name, args, { confirmed: true }),
          }
          win.__structSelectionAiTools = selectionHook
          disposers.push(() => {
            if (win.__structSelectionAiTools === selectionHook) delete win.__structSelectionAiTools
          })
        }
      } catch (error) {
        console.warn('[bio-plugin-struct] struct.axis_* / 选择集 AI 工具注册失败', error)
      }
    } else {
      console.warn(
        '[bio-plugin-struct] 宿主没有 api.tools（旧宿主）：struct.axis_* / 选择集 AI 工具未注册；' +
          '轴线绘制 / 编辑 / 导入与选择集仍可使用。',
      )
    }

    /**
     * 把一条轴线命令送进命令坞：等价于在命令坞输入文本并按 Enter。
     *
     * 能力探测（如实降级，不伪造命令）：
     *
     *  1. 宿主若有 `submit(text)`（dock 输出口契约，也是测试替身会提供的形状）
     *     就直接用——它就是"回车"；
     *  2. 否则走 `execute(providerId, text)`：与命令坞按 Enter 是同一条执行
     *     入口（历史、会话、`provider.execute` 全都一致），只是不往输入框里
     *     写字符；
     *  3. 两样都没有时返回失败，功能区按钮保持禁用并给出原因。
     *
     * 注意：`CommandService`（`api.commands`）本身没有 `submit`——`submit`
     * 属于 `bio-plugin-command` 的 dock sink。本函数因此以 `execute` 为主
     * 路径，不能假设宿主一定有 `submit`。
     */
    const commandAvailable = () =>
      commandService !== null &&
      typeof commandService === 'object' &&
      (typeof commandService.submit === 'function' || typeof commandService.execute === 'function')

    const submitStructCommand = (text) => {
      if (commandService === null || typeof commandService !== 'object') {
        return { ok: false, message: t('struct.axes.disabled.noCommandService') }
      }
      if (typeof commandService.submit === 'function') {
        try {
          commandService.submit(text)
          return { ok: true }
        } catch (error) {
          return { ok: false, message: error instanceof Error ? error.message : String(error) }
        }
      }
      if (typeof commandService.execute === 'function') {
        const providers =
          typeof commandService.providers === 'function' ? commandService.providers() : []
        const provider = Array.isArray(providers)
          ? providers.find((item) => item?.id === STRUCT_COMMAND_PROVIDER_ID) ?? null
          : null
        if (provider === null) {
          return { ok: false, message: t('struct.axes.disabled.noProvider') }
        }
        try {
          return Promise.resolve(commandService.execute(provider.id, text)).then(
            (result) => result ?? { ok: true },
            (error) => ({
              ok: false,
              message: error instanceof Error ? error.message : String(error),
            }),
          )
        } catch (error) {
          return { ok: false, message: error instanceof Error ? error.message : String(error) }
        }
      }
      return { ok: false, message: t('struct.axes.disabled.noCommandService') }
    }

    // 视图页命令都是"不需要下一步"的回执：report 走顶部 toast（不再是提示条）。
    const viewCommands = createViewCommandRegistrar({
      api,
      store,
      viewport: viewportCommands,
      report: toastResult,
    })
    // 「结果」页（变形族按钮 + 11 条结果视图 + 放大/着色等 + 结果表 + 报告
    // 占位，按物理量分为「变形与模态 / 内力 / 应力 / 输出」四组）：与视图
    // 命令共用注册器逻辑
    // （标题变了才重注册；同 id 骨架占位只告警一次）。
    // 「荷载 · 显示」（P304 / 需求 5）：三个独立开关 + 样式/方向下拉。命令注册在荷载页
    // （`tab: 'load'`），但读写的是本包的 store / 视口状态，因此归本插件。
    const loadDisplayCommands = createRibbonCommandRegistrar({
      api,
      commands: () => createLoadDisplayCommands({ store, report: toastResult, api }),
      label: t('struct.auto.b7465af4f0'),
    })
    const resultCommands = createRibbonCommandRegistrar({
      api,
      commands: () => createResultCommands({ store, report: toastResult, api }),
      label: t('struct.auto.6c0fb8f346'),
    })
    // 「结果 · 阶次 / 步」：统一「阶次 / 步」下拉（变形按钮在 `resultCommands`
    // 里）。选项按当前工况 `cases[name]` 的结果动态生成，数据依赖强，与静态视图
    // 命令分开注册，见 `mode-commands.js` 文件头。
    const modeCommands = createModeCommands({ store, report: toastResult, api })
    const modeCommandRegistrar = createRibbonCommandRegistrar({
      api,
      commands: () => modeCommands.commands,
      label: t('struct.auto.22b0e9df80'),
    })
    // 「建模」页五条点画命令（框架 / 面 / 节点 / 连接）。标题现读视口绘制态：
    // 绘制中按钮的勾选槽显示 ✓；同 id 再次点击退出（见 model-commands.js）。
    const modelCommands = createModelCommandRegistrar({
      api,
      viewport: viewportCommands,
      report: flash,
    })

    /**
     * 功能区「轴网」组：「导入轴网 / 直线轴线 / 折线轴线 / 圆弧轴线 / 编辑轴网 /
     * 删除轴网」。
     *
     * 放在「编辑」页（`tab: 'define'`），`group: 'axes'`。工作台的
     * 「轴网生成」入口（`struct.model.grid`）已从 Ribbon 移除，本组只保留
     * 导入 / 绘制 / 编辑 / 删除轴线的按钮；order 21 起依次 21–26。
     *
     * 三条绘制 / 删除按钮不自己执行几何：`run` 把 `AX` / `AXP` / `AXA` /
     * `AXD` 送进命令坞（`submitStructCommand`），与用户手输命令走同一条
     * provider 执行入口——不存在第二套绘制实现。编辑按钮打开对话框，不依赖
     * 命令层。
     *
     * 描述符工厂放在 `axes-edit-dialog.js`（`index.js` 的 import 图含 three，
     * Node 单测无法 import 本文件，见 `ribbon-axes.test.js`）。
     */
    const axesCommands =
      typeof api.registerRibbonCommand === 'function'
        ? createRibbonCommandRegistrar({
            api,
            commands: () =>
              createAxesRibbonCommands({
                store,
                viewport: viewportCommands,
                submitCommand: submitStructCommand,
                openImport: openAxesImport,
                openEdit: openAxesEdit,
                commandAvailable,
                report: toastResult,
              }),
            label: t('struct.auto.cf9e65b93d'),
          })
        : null
    /**
     * 「轴网」组的三条变换按钮（order 27–29，紧接「删除轴网」26）。
     *
     * 只提交 `AXMOVE` / `AXROTATE` / `AXMIRROR`：选择集读取、批量 PATCH 与
     * 一条 undo 全在命令 provider 里，按钮不重复实现几何。描述符放在
     * `axes-transform-commands.js`（Node 单测可直接 import）。
     */
    const axesTransformCommands =
      typeof api.registerRibbonCommand === 'function'
        ? createRibbonCommandRegistrar({
            api,
            commands: () =>
              createAxesTransformRibbonCommands({
                store,
                viewport: viewportCommands,
                submitCommand: submitStructCommand,
                commandAvailable,
                report: toastResult,
              }),
            label: t('struct.auto.c2c34decfb'),
          })
        : null
    /**
     * 「参照」组的导入 / 管理 / 显示开关按钮（order 31–33，紧接「轴网」29）。
     *
     * 参照是只读显示层：三个按钮只打开对话框或切本地显示开关，不提交任何
     * 结构编辑命令。描述符工厂在 `references-commands.js`（纯逻辑，Node 可测）。
     */
    const referencesCommands =
      typeof api.registerRibbonCommand === 'function'
        ? createRibbonCommandRegistrar({
            api,
            commands: () =>
              createReferenceRibbonCommands({
                store,
                openImport: openReferenceImport,
                openManage: openReferenceManage,
                report: toastResult,
              }),
            label: t('struct.auto.73ac2b9129'),
          })
        : null
    // 对象捕捉（2026-12-05 用户裁决）：不再占「建模」ribbon 页，改状态栏按钮 +
    // 上拉菜单。原「建模」页只有这一组命令，撤掉后页签自动隐藏（ribbon 只显示
    // 有命令的页签）；绘制命令仍在各自的专业页签里。
    const snapStatus = createSnapStatusItem({ store, api })
    let snapStatusHandle = null
    const registerStatusItem = api.registerStatusItem
    if (typeof registerStatusItem === 'function') {
      try {
        snapStatusHandle = registerStatusItem(snapStatus.item)
        disposers.push(() => snapStatusHandle?.dispose?.())
      } catch (error) {
        console.warn('[bio-plugin-struct] 捕捉状态项注册失败', error)
      }
    }
    viewCommands.sync()
    loadDisplayCommands.sync()
    resultCommands.sync()
    modeCommandRegistrar.sync()
    modelCommands.sync()
    axesCommands?.sync()
    axesTransformCommands?.sync()
    referencesCommands?.sync()
    // 移除「建模」页后让功能区重算页签可见性（没有命令的页签自动隐藏）。
    try {
      api.shell?.ribbon?.refresh?.()
    } catch (error) {
      console.warn('[bio-plugin-struct] 刷新功能区失败', error)
    }

    /**
     * 需求 5：AI / 脚本改文档后，荷载页「显示荷载」的样式下拉必须**即时**反映
     * 新增 / 改名 / 删除的样式。
     *
     * 宿主（`app.js`）在 `struct/document-changed` 上统一 `ribbon.refresh()`，
     * 但那一刻视口的文档快照还是旧的：快照由 `bio:struct-geometry-changed`
     * 另走一次异步 `/api/state`。注册器即使 `refresh()`，`options()` 读到的
     * 仍是旧 `store.document`。所以这里显式订阅同一事件，先重读**文档快照**
     * （`/api/struct/state`，与画布几何是两条通道），再让注册器 sync；注册器
     * 的候选项签名比较保证只有内容真变了才 refresh，不会每次文档事件都重建。
     */
    const documentEvents = api?.structWorkbench
    if (documentEvents !== null && typeof documentEvents === 'object' && typeof documentEvents.on === 'function') {
      const off = documentEvents.on('struct/document-changed', () => {
        const refresh = typeof store.refreshDocument === 'function' ? store.refreshDocument() : null
        Promise.resolve(refresh)
          .catch((error) => {
            console.warn('[bio-plugin-struct] 文档变更后重读快照失败', error)
          })
          .finally(() => loadDisplayCommands.sync())
      })
      if (typeof off === 'function') disposers.push(off)
    }

    /**
     * 结果视图切换 API（P331）：专业插件（钢结构 / 混凝土）的「D/C 云图」
     * 按钮在三维视口里打开结果云图，而不是再弹一个二维投影对话框。
     *
     * 只暴露 `{ open(providerId), list() }` 两个动作，**不暴露 store/视口**：
     * 专业插件不需要（也不应该）拿到基础包内部状态。旧宿主没有这个键时，
     * 专业插件按 `typeof` 探测并退回原来的对话框，基础视口不受影响。
     *
     * 挂载点选在全部注册器 sync 之后：钢/混凝土插件的 `apply()` 在结构插件
     * 之后按 profile 顺序执行，此时键已经存在。
     */
    disposers.push(
      installStructResultViewApi(api, createStructResultViewApi({ store })),
    )
    /**
     * 「当前选择」只读 API（P333）：专业插件结果对话框的筛选有一维是
     * 「当前选中构件」。只暴露 `{ members() }`（正整数 id 数组），不暴露
     * store/写入口；旧宿主没有这个键时专业插件退回「全部构件」。
     */
    disposers.push(
      installStructSelectionApi(api, createStructSelectionApi({ store })),
    )
    /**
     * 跨包结果云图注册表（P326）：provider 由别的插件注册/注销，**不会**
     * 改 store 状态，所以这里单独订阅。
     *
     * P333 用户裁决：**「结果」页不再由注册表动态生成「结果云图」组**，
     * 云图入口只放在钢/混凝土各自的 Ribbon。因此这里不再 `sync()` 结果页
     * 命令（注册表变化不再改变任何静态按钮）。保留的唯一职责是：当前选中的
     * provider 被注销（插件热卸载/重载）时清掉选择，视图回到原始模型，
     * 否则工具栏会留一个"勾着但永远没有数据"的状态。
     */
    disposers.push(
      subscribeResultColorProviders(() => {
        if (
          store.resultColorProviderId !== null &&
          getResultColorProvider(store.resultColorProviderId) === null
        ) {
          store.setResultColorProvider(null)
        }
      }),
    )
    disposers.push(() => {
      clearTimeout(promptTimer)
      viewCommands.dispose()
      loadDisplayCommands.dispose()
      resultCommands.dispose()
      modeCommandRegistrar.dispose()
      modelCommands.dispose()
      axesCommands?.dispose()
      axesTransformCommands?.dispose()
      referencesCommands?.dispose()
      modeCommands.dispose()
      snapStatus.dispose()
    })

    // 工作台（锁 / 自动锁）经窗口事件把信息回执交过来：落到同一条顶部 toast。
    // 监听必须随插件卸载摘掉，否则重挂后同一个回执会被两个监听各弹一次。
    disposers.push(() => installInfoNotice(null))
    if (typeof window !== 'undefined') disposers.push(listenStructInfo(window))

    // P7.15：干净求解成功后工作台派发 `bio:struct-result-view { view }`，
    // 这里接住并切结果视图（至少 deformation）。监听随插件卸载摘掉，
    // 重挂不会同一事件被两个监听各处理一次。
    if (typeof window !== 'undefined') {
      disposers.push(listenResultView({ store, targetWindow: window }))
    }

    // 工作平面标题跟着会话态走：键盘 W、相机预设 2/3、换工作区重置都会改它，
    // 而这些都是视口内部状态，不会触发 store 变化，必须单独订阅。
    disposers.push(viewportCommands.onWorkplaneChange(() => viewCommands.sync()))
    // 绘制态同理：✓ 来自勾选槽，是视口会话态，store 变化时不会触发重注册。
    disposers.push(
      viewportCommands.onDrawModeChange(() => {
        modelCommands.sync()
        // 「轴网」的绘制 / 编辑 / 删除 / 变换按钮在绘制态下禁用（原因：先按 Esc）。
        axesCommands?.sync()
        axesTransformCommands?.sync()
        referencesCommands?.sync()
      }),
    )

    // 标题是**注册时快照**的（字符串标题），所以显示偏好/结果视图一变就重注册
    // 改过标题的那几条。函数标题也能在这里受益：解析后的文本没变就不重建。
    // 勾选态（图层开关/结果视图）不重注册——注册器发现 checked 变化时只调
    // ribbon.refresh()，功能区就地更新恒定 1em 的勾选槽，按钮宽度不变。
    disposers.push(
      store.subscribe(() => {
        viewCommands.sync()
        loadDisplayCommands.sync()
        resultCommands.sync()
        modeCommandRegistrar.sync()
        // 文档打开 / 关闭、轴线条数或选择变化 → 「轴网」按钮的 enabled /
        // disabledReason 就地更新（注册器只在签名变化时 refresh，不重建按钮）。
        axesCommands?.sync()
        axesTransformCommands?.sync()
        referencesCommands?.sync()
        snapStatusHandle?.update()
      }),
    )

    // 状态栏跟随数据
    disposers.push(store.subscribe((state) => api.setStatus(state.status || t('struct.auto.4580f5ce58'))))

    // 工作区由本插件提供：应用不需要知道"门式刚架"是什么
    const requested = api.params.get('workspace')
    // URL 的 `?scale=` 是**用户指定倍数**（旧语义就是放大倍数）：写倍数并切到
    // custom，否则默认的自适应模式会把它忽略掉。
    const requestedScale = api.params.get('scale')
    if (requestedScale) {
      store.setScale(requestedScale)
      store.setDeformationScaleMode('custom')
    }

    const offWorkspace = api.onWorkspaceChange((workspace) => {
      store.openWorkspace(workspace.id).catch((error) => {
        api.notify(t('struct.auto.9bef1f02d8', { p0: error.message }), 'error')
      })
    })
    disposers.push(offWorkspace)

    store
      .loadWorkspaces()
      .then((workspaces) => {
        if (workspaces.length === 0) {
          api.notify(t('struct.auto.d6df92b3e5'), 'error')
          return
        }
        api.setWorkspaces(workspaces)
        const target = workspaces.find((item) => item.id === requested) ?? workspaces[0]
        api.shell.selectWorkspace(target.id)
        // 宿主首屏预取了几何时直接复用：`/api/state` 与宿主 open **并发**发出，
        // 插件晚一点装载也能立刻拿到已经到达的几何（画布不必再等一次构建）。
        // 宿主没提供（别的宿主 / 切换工作区）时为 null，store 自己 fetch。
        const prefetched =
          typeof api.structInitialGeometry === 'function'
            ? api.structInitialGeometry(target.id)
            : null
        return store.openWorkspace(
          target.id,
          prefetched === null ? undefined : { geometry: prefetched },
        )
      })
      .catch((error) => api.notify(t('struct.auto.fbaf942931', { p0: error.message }), 'error'))

    return () => {
      for (const dispose of disposers) dispose()
    }
  },
}
