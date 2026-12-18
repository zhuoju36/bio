/**
 * `@building-in-one/bio-plugin-bim` 的客户端模块。
 *
 * 四个只读面板 + 「开始」页签的文件/链接组与「查看」功能区页签：
 *
 * | 面板 id | 槽位 | 内容 |
 * |---|---|---|
 * | `bio-plugin-bim.model-tree` | left | 链接 → 项目→场地→建筑→楼层→构件；搜索/楼层显隐 |
 * | `bio-plugin-bim.properties` | right(properties) | 链接/类型/名称/GUID/楼层 + 属性集分组表 |
 * | `bio-plugin-bim.viewport` | main | three 场景 + 每链接一个 `SceneProvider` |
 * | `bio-plugin-bim.clash` | 底部 dock（旧宿主 bottom） | 碰撞结果列表；点一条定位（M3） |
 *
 * ## 边界
 *
 * 不 import `bio-plugin-struct-workbench`（另一个专业，不能互相耦合），
 * 不 import `bio-ui`（客户端插件唯一契约是宿主 facade），不写文档、
 * 不做编辑/撤销/求解。`/api/ifc/*`（含 `?link=`）与 `/api/bim/project/*`
 * 是唯一数据源。
 *
 * ## 多链接
 *
 * 宿主的多链接注册表（`bio-plugin-ifc` 的 `IfcLinkRegistry`）持有 IFC 会话；
 * 客户端 `project-store.js` 每个链接一个 `bim-store.js`，面板只读项目状态。
 * 项目文档（`bim-project` v1）只存链接与视图状态，绝不存 IFC 字节/几何。
 *
 * ## 调试句柄
 *
 * `globalThis.__bioBim` 暴露项目 store 与插件元数据，供浏览器冒烟测试
 * （Playwright 读链接/选中/相机）与现场排查使用；卸载时摘掉。
 */

import { createBimStore } from './bim-store.js'
import { CLASH_PANEL_ID, createClashDockTab, createClashPanel } from './clash-panel.js'
import { createProjectStore } from './project-store.js'
import { createModelTreePanel, TREE_PANEL_ID } from './tree-panel.js'
import { createPropertiesPanel, PROPERTIES_PANEL_ID } from './properties-panel.js'
import { registerBimRibbon } from './ribbon.js'
import { createViewportPanel, VIEWPORT_PANEL_ID } from './viewport-panel.js'
import { createBimClientTools } from './tools.js'

/** 与 `src/index.ts` 的 `BIM_PLUGIN_ID` 保持一致（由服务端测试钉住）。 */
export const PLUGIN_ID = 'bio-plugin-bim'

/** 三个面板的稳定 id（宿主/验收脚本按它查找）。 */
export const BIM_PANEL_IDS = Object.freeze({
  tree: TREE_PANEL_ID,
  properties: PROPERTIES_PANEL_ID,
  viewport: VIEWPORT_PANEL_ID,
  clash: CLASH_PANEL_ID,
})

/** 调试句柄键。 */
export const BIM_GLOBAL_KEY = '__bioBim'

const plugin = {
  id: PLUGIN_ID,
  apply(api) {
    if (api === null || typeof api !== 'object' || typeof api.registerPanel !== 'function') {
      // 开发期错误用英文：这是宿主契约缺失，不是终端用户会看到的界面文案。
      throw new Error('bio-plugin-bim: host facade must provide api.registerPanel(panel)')
    }
    const store = createProjectStore({
      notify: (message, kind) => {
        if (typeof api.notify === 'function') api.notify(message, kind ?? 'info')
      },
    })

    // 碰撞结果：正常宿主进底部共享 dock，与 AI 助手并列；旧宿主退回 bottom 面板。
    const registerClash =
      typeof api.registerDockTab === 'function'
        ? () => api.registerDockTab(createClashDockTab(store, api))
        : () => api.registerPanel(createClashPanel(store, api))
    const disposers = [
      api.registerPanel(createModelTreePanel(store, api)),
      api.registerPanel(createPropertiesPanel(store, api)),
      api.registerPanel(createViewportPanel(store, api)),
      registerClash(),
      registerBimRibbon(api, store),
    ]

    // ADR-0058 M3：五条只读 AI 工具（bim.list_elements / get_element /
    // isolate_storey / color_by_property / measure）。宿主没有 api.tools
    // （旧宿主）时跳过注册但不让面板失效；与其它客户端插件同口径。
    if (
      api.tools !== undefined &&
      api.tools !== null &&
      typeof api.tools.register === 'function'
    ) {
      for (const tool of createBimClientTools({ store })) {
        disposers.push(api.tools.register(tool))
      }
    } else {
      console.warn(
        '[bio-plugin-bim] 宿主没有 api.tools（旧宿主），bim.* AI 工具未注册；面板与视口不受影响。',
      )
    }

    // 功能区按钮的 enabled/下拉选项是读 store 的**函数**；store 变化后必须
    // 让外壳重算一次。否则"导入前注册的按钮"会一直保持禁用态，直到下一次
    // 无关的 refresh（真实浏览器里表现为「卸载 IFC」点不动）。
    if (typeof api.refreshRibbon === 'function') {
      disposers.push(store.subscribe(() => {
        try {
          api.refreshRibbon()
        } catch (error) {
          console.warn('[bio-plugin-bim] 刷新功能区失败', error)
        }
      }))
    }

    const debugHandle = {
      pluginId: PLUGIN_ID,
      panelIds: BIM_PANEL_IDS,
      store,
      // 便于 Playwright / 控制台直接驱动，不必模拟 DOM 点击。
      importIfc: (path, meta) => store.importLink(path, meta),
      unloadLink: (linkId) => store.unloadLink(linkId),
      openProject: (path, options) => store.openProject(path, options),
      saveProject: (path) => store.saveProject(path),
      newProject: () => store.newProject(),
      getProjectDoc: () => store.toDoc(),
      getLinks: () => store.getLinks(),
      setLinkVisible: (linkId, visible) => store.setLinkVisible(linkId, visible),
      // 坐标对齐：真机验收/控制台可以绕过对话框直接设置平移/旋转/缩放。
      setLinkTransform: (linkId, transform) => store.setLinkTransform(linkId, transform),
      getLinkTransform: (linkId) => store.getLinkTransform(linkId),
      resetLinkTransform: (linkId) => store.resetLinkTransform(linkId),
      // 剖切（M2）：真机验收/控制台可以直接设置，不必点对话框。
      getSection: () => store.getSection(),
      setSection: (patch) => store.setSection(patch),
      // 碰撞检查（M3）：真机验收/控制台可直接驱动，不必点对话框。
      runClashCheck: (input) => store.runClashCheck(input),
      clearClashes: () => store.clearClashes(),
      focusClash: (clashId) => store.focusClash(clashId),
      getClashes: () => store.getClashes(),
      // 按属性着色（M2）：与 UI 同一套 store API，供验收脚本/后续 AI 工具复用。
      loadPropertyCatalog: (linkId) => store.loadPropertyCatalog(linkId),
      getPropertyCatalog: (linkId) => store.getPropertyCatalog(linkId),
      applyPropertyColor: (linkId, rule) => store.applyPropertyColor(linkId, rule),
      clearPropertyColor: (linkId) => store.clearPropertyColor(linkId),
      getPropertyColor: (linkId) => store.getPropertyColor(linkId),
      getPropertyColorRule: (linkId) => store.getPropertyColorRule(linkId),
      selectElement: (linkId, elementId) => store.selectElement(linkId, elementId),
      selectElements: (items, options) => store.selectElements(items, options),
      clearSelection: () => store.clearSelection(),
      selectAllVisible: () => store.selectAllVisible(),
      invertVisibleSelection: () => store.invertVisibleSelection(),
      getSelection: () => store.getSelection(),
      getVisibleElements: () => store.getVisibleElements(),
      hideSelected: () => store.hideSelected(),
      showAll: () => store.showAll(),
      fitAll: () => store.fitAll(),
      fitSelected: () => store.fitSelected(),
      getState: () => store.getState(),
      // 相机/控制器姿态：冒烟测试验证"右键旋转真的动了相机"。
      getViewportDebug: () => store.getViewportDebug(),
      getCamera: () => store.getCamera(),
      // 构件中心 → 客户端坐标：验收脚本用它定位"点哪里"（真实用户看屏幕）。
      getElementScreenPoint: (linkId, id) => store.getElementScreenPoint(linkId, id),
    }
    if (typeof globalThis === 'object' && globalThis !== null) {
      globalThis[BIM_GLOBAL_KEY] = debugHandle
    }

    return () => {
      for (const dispose of disposers) {
        try {
          dispose()
        } catch (error) {
          console.warn('[bio-plugin-bim] 卸载组件失败', error)
        }
      }
      store.dispose()
      if (globalThis?.[BIM_GLOBAL_KEY] === debugHandle) delete globalThis[BIM_GLOBAL_KEY]
    }
  },
}

export default plugin
