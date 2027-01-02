/**
 * 结构工作台的客户端模块。
 *
 * 五个**只读**面板（槽位/分组见 `bio-ui/src/types.ts`）：
 *
 * | 面板 id | 槽位 | 分组 | 内容 |
 * |---|---|---|---|
 * | `struct-workbench.model-tree` | left | — | 节点/构件/板墙/支座/约束/预应力/荷载/施工阶段 |
 * | `struct-workbench.properties` | right | properties | 选中实体的字段（5 高频项 + 更多） |
 * | `struct-workbench.case-tree` | right | analysis | 工况树 + 状态表 |
 * | `struct-workbench.results` | right | results | 每工况极值 + 验算三态；含两个区域 |
 * | `struct-workbench.tables` | bottom | tables | 旧宿主兼容：结果表/校验问题/消息（P272 起有 dock 时改为三个 dock 标签） |
 *
 * 旧「荷载」面板（`struct-workbench.loads`）按用户裁决移除：右栏「分析」段
 * 只保留工况树，组内只剩一个面板，段标题下拉自然消失。荷载编辑仍可从
 * 功能区「施加荷载」与底栏结果表的荷载入口打开。
 *
 * 按 ADR-0017 §十，编排服务不含 UI；本模块也不含编排——
 * 它只订阅编排发出的两条事件（`struct/document-changed` / `struct/result-changed`），
 * 重新读源并重画。
 *
 * ## 宿主怎么接
 *
 * `apply(api)` 会依次尝试：
 *
 *  1. `api.structWorkbench`（宿主对 ClientPluginApi 的扩展）；
 *  2. `api.structAnalysis`（服务面的只读方法同名，但没有事件订阅）；
 *  3. `globalThis.__BIO_STRUCT_WORKBENCH__`（无法扩展 facade 时的全局桥）。
 *
 * 数据源形状见 `store.js` 文件头。**没有数据源时面板显示等待提示**，
 * 不编造数据、不假装"已加载"。
 *
 * 事件订阅是可选的第二条通道：宿主也可以自己解析 SSE/WebSocket 后调用
 * `store.applyEvent(event, payload)`；两条路径进同一套处理。
 */

import { createAnalysisCommands } from './analysis-commands.js'
import { createAssignCommands } from './assign-commands.js'
import { SECTION_GROUP_ORDER } from './object-tab-order.js'
import { createResultTabGate, MEMBER_DESIGN_TAB_ID } from './result-tabs.js'
import { createReleaseDisplayCommand } from './release-display.js'
import { createSectionAnalysisCommand } from './section-analysis-command.js'
import { createCaseCommands } from './case-commands.js'
import { openCaseDialog } from './case-dialog.js'
import { caseTreePanel, RUN_CASE_EVENT } from './case-tree.js'
import { openCombinationDialog } from './combination-dialog.js'
import { loadSectionShapesFromVendor, openMaterialDialog, openSectionDialog } from './definitions-dialog.js'
import { ensureSectionShapeRegistry } from './section-shape-registry.js'
import { openMassSourceDialog } from './mass-source-dialog.js'
import { canEditLinkProperty, openLinkPropertyDialog } from './link-property-dialog.js'
import { openResponseSpectrumDialog } from './response-spectrum-dialog.js'
import { openTimeFunctionDialog } from './time-function-dialog.js'
import { createFileCommands } from './file-commands.js'
import { createHistoryCommands } from './history-commands.js'
import { subscribeLocale, t } from './i18n.js'
import { createLibraryCommands } from './library-commands.js'
import { createLoadCommands } from './load-commands.js'
import { createModelLockStatusItem, guardDialogEntry, withModelLock } from './model-lock.js'
import { createSelectionStatusItem } from './selection-status.js'
import { openLoadEditorDialog } from './load-editor-dialog.js'
import { createUnitsStatusItem } from './units-status.js'
import {
  SPAN_POINT_TYPE,
  countCompatibleSelection,
  noCompatibleSelectionText,
} from './load-target.js'
import { createGroupCommands } from './group-commands.js'
import { createTransformCommands } from './transform-commands.js'
import { modelTreePanel } from './model-tree.js'
import { propertiesPanel } from './properties.js'
import { resultsPanel } from './results.js'
import {
  BIO_SELECTION_SERVICE_ID,
  createSelectionService,
} from './selection-service.js'
import { idListKey } from './selection-key.js'
import { store } from './store.js'
import {
  RESULT_TABLE_TAB,
  SHOW_TABLE_TAB_EVENT,
  registerTablesDockTabs,
  showTablesTab,
  tablesPanel,
} from './tables.js'

/** 从宿主 facade / 全局桥里找一个可用的数据源。 */
export function resolveSource(api) {
  const candidates = [
    api?.structWorkbench,
    api?.structAnalysis,
    /** 没有 facade 扩展能力时的兜底；宿主在启动时挂上去。 */
    typeof globalThis === 'object' ? globalThis.__BIO_STRUCT_WORKBENCH__ : undefined,
  ]
  for (const candidate of candidates) {
    if (candidate === null || candidate === undefined) continue
    if (
      (typeof candidate === 'object' || typeof candidate === 'function') &&
      typeof candidate.document === 'function'
    ) {
      return candidate
    }
  }
  return undefined
}

/**
 * 视口选择广播事件（与 `bio-plugin-struct/client/store.js` 的
 * `SELECTION_CHANGED_EVENT` 同名）。
 *
 * 为什么不 import 对方：两个客户端插件互不依赖（换 profile 可能只装一个）。
 * 窗口事件是本仓库既有的跨包约定（`bio:struct-solved` / `bio:struct-set-case`），
 * 这里沿用；载荷 `{ members, nodes, primary }` 只含正整数 id。
 */
const STRUCT_SELECTION_EVENT = 'bio:struct-selection-changed'

/** 材料图标（与骨架占位同一形状，按钮外观连续）。 */
const MATERIAL_ICON =
  '<svg viewBox="0 0 24 24" width="24" height="24" fill="none" stroke="currentColor" ' +
  'stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">' +
  '<path d="M12 3l8 5v8l-8 5-8-5V8z"/><path d="M4 8l8 5 8-5M12 13v8"/></svg>'

/** 截面图标。 */
const SECTION_ICON =
  '<svg viewBox="0 0 24 24" width="24" height="24" fill="none" stroke="currentColor" ' +
  'stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">' +
  '<path d="M4 6h16v12H4zM4 12h16M8 6v6"/></svg>'

/** 质量源图标：带提环的质量块落在基准线上（质量 / 重力语义，区别于材料立方体）。 */
const MASS_SOURCE_ICON =
  '<svg viewBox="0 0 24 24" width="24" height="24" fill="none" stroke="currentColor" ' +
  'stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">' +
  '<path d="M9 8V6.5a3 3 0 0 1 6 0V8"/><path d="M7 8h10l2 12H5z"/><path d="M3 21h18"/></svg>'

/** 反应谱图标：坐标轴上的下降尖峰谱曲线（不是时间波形）。 */
const RESPONSE_SPECTRUM_ICON =
  '<svg viewBox="0 0 24 24" width="24" height="24" fill="none" stroke="currentColor" ' +
  'stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">' +
  '<path d="M4 4v16h16"/><path d="M6 7l2.5 4 2-1 2 5 2.5-2 3 5"/></svg>'

/** 时程函数图标：坐标轴上的连续光滑波形（时间变化语义）。 */
const TIME_FUNCTION_ICON =
  '<svg viewBox="0 0 24 24" width="24" height="24" fill="none" stroke="currentColor" ' +
  'stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">' +
  '<path d="M4 4v16h16"/><path d="M5.5 12c1.5-4 3-4 4.5 0s3 4 4.5 0 3-4 4.5 0"/></svg>'

/**
 * 定义类命令的标题。
 *
 * P313 用户裁决：**Ribbon 按钮文字不带数量**（`材料（3）` 这种计数会让
 * 按钮宽度随文档内容跳动，且"定义了几条"不是按钮要回答的问题）。所以标题
 * 只是函数式取词条；函数保留是为了切语言后 `ribbon.refresh()` 能重新求值，
 * 不需要重注册。
 *
 * @param {string} labelKey i18n key（例如 `workbench.define.material`）
 * @returns {() => string}
 */
function definitionTitle(labelKey) {
  return () => t(labelKey)
}

/**
 * 注册定义类命令（材料 / 框架截面 / 面截面 / 质量源 / 反应谱 / 时程函数）。
 *
 * P349：材料留在「定义」页，框架截面与面截面分别挂到「框架」「面」对象页签
 * 的「截面」组（与指定命令同页、不同组）；其余定义入口仍在「定义」页。
 *
 * ## 为什么用 try/catch
 *
 * `examples/bio-demo-web/public/ribbon-skeleton.js` 里仍有同 id 的占位，
 * 而功能区对重复 id **直接抛错**（这正是占位机制的提醒）。那个文件不归本插件
 * 所有，也不该由插件去改；合并时由主分支删除占位即可。在此之前：
 *
 *  - 捕获重复 id 并**显式提示**要删哪个占位，而不是静默跳过；
 *  - 五个面板与其余命令照常装配——一条命令注册失败不该让整个工作台消失。
 *
 * ## 数据源能力也要检查
 *
 * `enabled()` 检查数据源是否真的提供 `definitions` / `saveMaterial(section)`：
 * 宿主没升级端点时按钮显示禁用 + 可操作原因，而不是点开一个永远保存失败的窗口。
 */
function registerDefinitionCommands(api, source, disposers) {
  const register = api.registerRibbonCommand
  if (typeof register !== 'function') {
    // 功能区是可选平台能力：没有它的宿主（测试替身 / 嵌入式装配）照常跑面板。
    return
  }

  const canEditMaterial = () =>
    source !== undefined &&
    typeof source.definitions === 'function' &&
    typeof source.saveMaterial === 'function'
  const canEditSection = () =>
    source !== undefined &&
    typeof source.definitions === 'function' &&
    typeof source.saveSection === 'function'
  const canEditSolidSection = () =>
    source !== undefined &&
    typeof source.definitions === 'function' &&
    typeof source.saveSolidSection === 'function'
  const canEditTimeFunction = () =>
    source !== undefined &&
    typeof source.definitions === 'function' &&
    typeof source.saveTimeFunction === 'function'
  const canEditMassSource = () =>
    source !== undefined &&
    typeof source.definitions === 'function' &&
    typeof source.saveMassSource === 'function'
  const missingReason = () => t('workbench.define.missing.definitions')
  const missingTimeFunctionReason = () => t('workbench.define.missing.time-function')
  const missingMassSourceReason = () => t('workbench.define.missing.mass-source')
  // 命名反应谱库（左列表右参数 CRUD）：需要定义快照 + 专用保存端点。
  const canEditResponseSpectrum = () =>
    source !== undefined &&
    typeof source.definitions === 'function' &&
    typeof source.saveResponseSpectrum === 'function'
  const missingResponseSpectrumReason = () => t('workbench.define.missing.response-spectrum')

  const commands = [
    {
      id: 'struct.define.material',
      title: definitionTitle('workbench.define.material', 'materials'),
      tab: 'define',
      group: 'material',
      groupLabel: () => t('workbench.group.material'),
      order: 10,
      icon: MATERIAL_ICON,
      enabled: canEditMaterial,
      disabledReason: missingReason,
      run() {
        if (!guardDialogEntry(store.state, 'dialog-save', (message, kind) => api.notify?.(message, kind))) {
          return
        }
        try {
          openMaterialDialog(api, { source, store })
        } catch (error) {
          api.notify?.(
            t('workbench.dialog.open-failed.material', {
              message: error instanceof Error ? error.message : String(error),
            }),
            'error',
          )
        }
      },
    },
    {
      id: 'struct.define.time-function',
      title: definitionTitle('workbench.define.time-function', 'timeFunctions'),
      tab: 'load',
      group: 'functions-mass',
      groupLabel: () => t('workbench.group.functions-mass'),
      order: 17,
      size: 'small',
      icon: TIME_FUNCTION_ICON,
      enabled: canEditTimeFunction,
      disabledReason: missingTimeFunctionReason,
      run() {
        if (!guardDialogEntry(store.state, 'dialog-save', (message, kind) => api.notify?.(message, kind))) {
          return
        }
        try {
          openTimeFunctionDialog(api, { source, store, onSaved: () => store.refresh() })
        } catch (error) {
          api.notify?.(
            t('workbench.dialog.open-failed.time-function', {
              message: error instanceof Error ? error.message : String(error),
            }),
            'error',
          )
        }
      },
    },
    {
      id: 'struct.define.mass-source',
      title: definitionTitle('workbench.define.mass-source', 'massSources'),
      tab: 'load',
      group: 'functions-mass',
      groupLabel: () => t('workbench.group.functions-mass'),
      order: 15,
      size: 'small',
      icon: MASS_SOURCE_ICON,
      enabled: canEditMassSource,
      disabledReason: missingMassSourceReason,
      run() {
        if (!guardDialogEntry(store.state, 'dialog-save', (message, kind) => api.notify?.(message, kind))) {
          return
        }
        try {
          openMassSourceDialog(api, { source, store, onSaved: () => store.refresh() })
        } catch (error) {
          api.notify?.(
            t('workbench.dialog.open-failed.mass-source', {
              message: error instanceof Error ? error.message : String(error),
            }),
            'error',
          )
        }
      },
    },
    {
      // 「函数与质量源」组（质量源 15 → 反应谱 16 → 时程函数 17）整组放在荷载页
      // （原在界面标题为「编辑」的 define 页）。组最小 order = 15，组秩排在
      // 荷载「定义」组（10）之后、节点施加组（20）之前。按钮打开**命名反应谱库**
      // （左列表右参数 CRUD）；谱数据只在这里定义，反应谱工况按 `spec.spectrumId` 引用。
      // 宿主缺定义端点时禁用并给出可操作原因，不弹一个保存必失败的窗口。
      id: 'struct.define.response-spectrum',
      title: definitionTitle('workbench.define.response-spectrum'),
      tab: 'load',
      group: 'functions-mass',
      groupLabel: () => t('workbench.group.functions-mass'),
      order: 16,
      size: 'small',
      icon: RESPONSE_SPECTRUM_ICON,
      hint: t('workbench.define.response-spectrum.hint'),
      enabled: canEditResponseSpectrum,
      disabledReason: missingResponseSpectrumReason,
      run() {
        if (!guardDialogEntry(store.state, 'dialog-save', (message, kind) => api.notify?.(message, kind))) {
          return
        }
        try {
          openResponseSpectrumDialog(api, { source, store, onSaved: () => store.refresh() })
        } catch (error) {
          api.notify?.(
            t('workbench.dialog.open-failed.response-spectrum', {
              message: error instanceof Error ? error.message : String(error),
            }),
            'error',
          )
        }
      },
    },
    {
      // v10 Link 属性库（ADR-0100）：命名 `linkProperties` 的 CRUD；宿主桥接
      // `/api/struct/definitions/link-property` 之前按钮禁用并给可操作原因。
      id: 'struct.define.link-property',
      title: () => t('workbench.define.link-property'),
      tab: 'links',
      group: 'link-property',
      groupLabel: () => t('workbench.group.link-property'),
      order: 10,
      icon: SECTION_ICON,
      enabled: () => canEditLinkProperty(source),
      disabledReason: () => t('workbench.define.missing.link-property'),
      run() {
        if (!guardDialogEntry(store.state, 'dialog-save', (message, kind) => api.notify?.(message, kind))) {
          return
        }
        try {
          openLinkPropertyDialog(api, { source, store, onSaved: () => store.refresh() })
        } catch (error) {
          api.notify?.(
            t('workbench.dialog.open-failed.link-property', {
              message: error instanceof Error ? error.message : String(error),
            }),
            'error',
          )
        }
      },
    },
    {
      // 框架截面与面截面是**两个入口**（ADR-0045）：窗口按类别固定口径，
      // 编辑时不可能把面截面改成框架截面。
      //
      // P349：两个入口从「定义」页迁到对象页签（框架 / 面）。定义页只留
      // 「材料」（含材料库）与工况类入口；按对象找截面定义更符合
      // 节点 → 框架 → 面 → 体块 → 连接的阅读顺序。
      id: 'struct.define.frame-section',
      title: definitionTitle('workbench.define.frame-section', 'frameSections'),
      tab: 'frames',
      group: 'section',
      groupLabel: () => t('workbench.group.section'),
      // 用户需求 3：框架 / 面页签的分组顺序统一为
      // **截面(10) → 绘制(20) → 指定(30)**。视图按钮组已集中到视图页签
      // （节点 / 框架与索 / 面 / 体块），对象页签不再保留「视图」组。
      // 数值来自 `object-tab-order.js`，不靠注册顺序；「绘制」由
      // `bio-plugin-struct` 注册，本包只用 10 与 30–39 的槽位。
      order: SECTION_GROUP_ORDER,
      icon: SECTION_ICON,
      enabled: canEditSection,
      disabledReason: missingReason,
      run() {
        if (!guardDialogEntry(store.state, 'dialog-save', (message, kind) => api.notify?.(message, kind))) {
          return
        }
        try {
          // 形状注册表按需动态加载（服务端下发的 bio-struct-analysis 构建产物）；
          // 失败时对话框显式报"注册表不可用"，不是弹一个空表单。
          openSectionDialog(api, {
            source,
            store,
            shapes: loadSectionShapesFromVendor,
            category: 'frame',
          })
        } catch (error) {
          api.notify?.(
            t('workbench.dialog.open-failed.frame-section', {
              message: error instanceof Error ? error.message : String(error),
            }),
            'error',
          )
        }
      },
    },
    {
      id: 'struct.define.surface-section',
      title: definitionTitle('workbench.define.surface-section', 'surfaceSections'),
      tab: 'surfaces',
      group: 'section',
      groupLabel: () => t('workbench.group.section'),
      // 与框架页签同一套槽位：截面 10 在最前（用户需求 3）。
      order: SECTION_GROUP_ORDER,
      icon: SECTION_ICON,
      enabled: canEditSection,
      disabledReason: missingReason,
      run() {
        if (!guardDialogEntry(store.state, 'dialog-save', (message, kind) => api.notify?.(message, kind))) {
          return
        }
        try {
          openSectionDialog(api, {
            source,
            store,
            shapes: loadSectionShapesFromVendor,
            category: 'surface',
          })
        } catch (error) {
          api.notify?.(
            t('workbench.dialog.open-failed.surface-section', {
              message: error instanceof Error ? error.message : String(error),
            }),
            'error',
          )
        }
      },
    },
    {
      // P4-A 索截面：材料 + 面积（无 I / J）。与框架截面同在「框架」页签的
      // 「截面」组，但走独立端点 /api/struct/definitions/cable-section。
      id: 'struct.define.cable-section',
      title: () => t('workbench.define.cable-section'),
      tab: 'frames',
      group: 'section',
      groupLabel: () => t('workbench.group.section'),
      order: SECTION_GROUP_ORDER + 2,
      icon: SECTION_ICON,
      enabled: canEditSection,
      disabledReason: missingReason,
      run() {
        if (!guardDialogEntry(store.state, 'dialog-save', (message, kind) => api.notify?.(message, kind))) {
          return
        }
        try {
          openSectionDialog(api, { source, store, category: 'cable' })
        } catch (error) {
          api.notify?.(
            t('workbench.dialog.open-failed.cable-section', {
              message: error instanceof Error ? error.message : String(error),
            }),
            'error',
          )
        }
      },
    },
    {
      // v8：体块也引用 SolidSection（只有 materialId）。宿主桥接
      // `/api/struct/definitions/solid-section` 之前，按钮禁用并给出可操作原因，
      // 不弹一个保存必然失败的窗口。
      id: 'struct.define.solid-section',
      title: definitionTitle('workbench.define.solid-section', 'solidSections'),
      tab: 'solids',
      group: 'section',
      groupLabel: () => t('workbench.group.section'),
      order: SECTION_GROUP_ORDER,
      icon: SECTION_ICON,
      enabled: canEditSolidSection,
      disabledReason: () => t('workbench.define.missing.solid-section'),
      run() {
        if (!guardDialogEntry(store.state, 'dialog-save', (message, kind) => api.notify?.(message, kind))) {
          return
        }
        try {
          openSectionDialog(api, { source, store, category: 'solid' })
        } catch (error) {
          api.notify?.(
            t('workbench.dialog.open-failed.solid-section', {
              message: error instanceof Error ? error.message : String(error),
            }),
            'error',
          )
        }
      },
    },
  ]

  const failed = []
  for (const command of commands) {
    try {
      disposers.push(register(command))
    } catch (error) {
      failed.push({ id: command.id, error })
    }
  }
  if (failed.length > 0) {
    const first = failed[0]
    api.notify?.(
      `定义命令注册失败（${failed.map((item) => item.id).join('、')}）：` +
        `${first.error instanceof Error ? first.error.message : String(first.error)}。` +
        '骨架占位（ribbon-skeleton.js 里的 struct.define.material / struct.define.section）' +
        '仍在时，合并到主分支时删除对应占位即可。',
      'error',
    )
  }
}

/**
 * 注册「定义 → 工况…」「定义 → 组合…」两条命令（P3）。
 *
 * 这是工况/组合**唯一的定义入口**：`load-commands.js` 曾注册的
 * `struct.load.case` / `struct.load.combination`（荷载页）已删除，避免同一
 * 对话框在荷载页各有一个入口。荷载页的「荷载样式…」由
 * `registerLoadCommands`（`load-commands.js`）注册，同属「定义」组；
 * 组合的自动生成入口在「定义荷载组合」对话框内，不再占 Ribbon 按钮。
 *
 * 与材料 / 截面命令同构：数据源能力检查 → 禁用 + 可操作原因；打开失败只提示，
 * 不影响其它命令装配。id 用 `struct.define.*` 命名空间，骨架里没有同名占位
 * （`ribbon-skeleton.js` 只有 material / section 两条），不会撞 id。
 */
function registerCaseDefinitionCommands(api, source, disposers) {
  const register = api.registerRibbonCommand
  if (typeof register !== 'function') return
  const canEditCase = () =>
    source !== undefined &&
    typeof source.document === 'function' &&
    typeof source.saveCase === 'function'
  const canEditCombination = () =>
    source !== undefined &&
    typeof source.document === 'function' &&
    typeof source.saveCombination === 'function'
  const icon =
    '<svg viewBox="0 0 24 24" width="24" height="24" fill="none" stroke="currentColor" ' +
    'stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">' +
    '<path d="M4 5h16v14H4zM4 10h16M9 10v9"/></svg>'
  const commands = [
    {
      id: 'struct.define.case',
      title: definitionTitle('workbench.define.case', 'loadCases'),
      tab: 'load',
      // 与荷载样式共用「定义」组（load-commands.js 注册的那一条），
      // 组秩 10 < 施加组 20，因此「定义」排在荷载页最前。
      group: 'load-definition',
      groupLabel: () => t('workbench.group.load-definition'),
      order: 11,
      icon,
      enabled: canEditCase,
      disabledReason: () => t('workbench.define.missing.case'),
      run() {
        if (!guardDialogEntry(store.state, 'dialog-save', (message, kind) => api.notify?.(message, kind))) {
          return
        }
        try {
          openCaseDialog(api, {
            source,
            store,
            onSaved: () => store.refresh(),
            // 「从当前选择加入激活」需要打开对话框那一刻的选中构件（结构化阶段
            // 编辑器，P7.3）。对话框不订阅后续选择变化：施工阶段是文档编辑，
            // 边选边加会让"这一阶段装了什么"随光标漂移。
            selectedMemberIds: Array.isArray(store.state.selectionSet?.members)
              ? store.state.selectionSet.members
              : [],
          })
        } catch (error) {
          api.notify?.(
            t('workbench.dialog.open-failed.case', {
              message: error instanceof Error ? error.message : String(error),
            }),
            'error',
          )
        }
      },
    },
    {
      id: 'struct.define.combination',
      title: definitionTitle('workbench.define.combination', 'loadCombinations'),
      tab: 'load',
      group: 'load-definition',
      groupLabel: () => t('workbench.group.load-definition'),
      order: 12,
      icon,
      enabled: canEditCombination,
      disabledReason: () => t('workbench.define.missing.combination'),
      run() {
        if (!guardDialogEntry(store.state, 'dialog-save', (message, kind) => api.notify?.(message, kind))) {
          return
        }
        try {
          openCombinationDialog(api, { source, store, onSaved: () => store.refresh() })
        } catch (error) {
          api.notify?.(
            t('workbench.dialog.open-failed.combination', {
              message: error instanceof Error ? error.message : String(error),
            }),
            'error',
          )
        }
      },
    },
  ]
  registerRibbonCommands(api, commands, { label: '定义（工况/组合）', disposers })
}

/** 24×24 荷载图标（五条命令各一个，形状不同，不只靠文字区分）。 */
const loadApplyIcon = (body) =>
  '<svg viewBox="0 0 24 24" width="24" height="24" fill="none" stroke="currentColor" ' +
  'stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">' +
  `${body}</svg>`

/**
 * 十二条独立施加入口：类型 / 目标范围写死在命令上，打开对话框时锁定，不给用户换错的机会。
 *
 * ## 四个施加组（荷载页）
 *
 * | group | 组名 | 按钮 |
 * |---|---|---|
 * | `nodal` | 节点荷载 | 节点荷载（大）、强制节点位移（大） |
 * | `frame` | 框架荷载 | 框架荷载（大）、框架温度荷载（小）、框架应变荷载（小）、跨内集中力（小） |
 * | `surface` | 面荷载 | 面荷载（大）、面导荷载（小）、面温度荷载（小）、面应变荷载（小） |
 * | `solid` | 体块荷载 | 实体面压力（小）、体块温度（小） |
 *
 * 强制节点位移与节点荷载**同组**（都是结点自由度上的作用），但它是**独立的
 * 大按钮**：类型由命令锁定为 `displacement`，不会与结点集中力在对话框里互换。
 * 二者物理量不同（m / rad vs N / N·m），共用一个命令会让用户把位移当力填。
 *
 * 文档层的 `temperature` / `strain` 同时支持框架、面和体块；Ribbon 现在按
 * 目标对象拆成独立入口，并用 `targetScope` 把选择限定在对应构件上：
 * 框架温度/应变只接受框架，面温度/应变只接受面，体块温度只接受体块。
 * 面应变仍只接受壳 / 膜面（纯弯板与只导荷面置灰并给出原因）；面荷载入口
 * 固定导到壳，只导荷面改用「面导荷载」。面导荷载是一条 `surface` 荷载，
 * 在对话框里选择到框架或到节点；底层文档 kind / transfer 字段不变。
 *
 * 分组顺序由**组内最小 order** 决定（ribbon 的 `orderedGroups`）：节点 20 <
 * 框架 30 < 面 40，因此 order 不能三组都写 20——那样会退化成按组 id 字母序。
 * 组内按钮再按自己的 order 连排（节点 20 / 强制位移 25 / 框架 30 / 框架温度 31 /
 * 框架应变 32 / 跨内集中力 33 / 面荷载 40 / 面导荷载 41 / 面温度 42 / 面应变 43 /
 * 面压力 50 / 体块温度 51）。
 *
 * 删除荷载（`load-commands.js` 的 `struct.load.remove`）放在独立的「卸载」组：
 * 它作用于**任意类型**的已选荷载，归进三组任何一组都会暗示"只删这一种"。
 */
export const APPLY_LOAD_ENTRIES = [
  {
    type: 'nodal',
    group: 'nodal',
    groupLabelKey: 'workbench.group.nodal',
    id: 'struct.load.apply.nodal',
    titleKey: 'workbench.load.apply.nodal',
    // 节点组的最小 order = 20：三组顺序（节点 → 框架 → 面）由组内最小 order 决定。
    order: 20,
    size: 'large',
    icon: loadApplyIcon('<path d="M12 3v11"/><path d="M8 10l4 4 4-4"/><circle cx="12" cy="19" r="2"/>'),
  },
  {
    type: 'displacement',
    group: 'nodal',
    groupLabelKey: 'workbench.group.nodal',
    id: 'struct.load.apply.displacement',
    titleKey: 'workbench.load.apply.displacement',
    // 25：与节点荷载同组、排在它后面（节点 20 < 强制位移 25）。
    order: 25,
    size: 'large',
    // 强制位移：构件端点 + 位移箭头（与结点荷载的向下力箭头区分）。
    icon: loadApplyIcon(
      '<path d="M4 4v16M4 12h12"/><path d="M12 8l4 4-4 4"/>' +
        '<path d="M18 5v14" stroke-dasharray="2 2"/>',
    ),
  },
  {
    type: 'line',
    group: 'frame',
    groupLabelKey: 'workbench.group.frame',
    targetScope: 'frame',
    id: 'struct.load.apply.frame',
    titleKey: 'workbench.load.apply.frame',
    order: 30,
    size: 'large',
    icon: loadApplyIcon(
      '<path d="M3 5h18"/><path d="M6 9v7M11 9v7M16 9v7M21 9v7"/>' +
        '<path d="M4 21h18"/>',
    ),
  },
  {
    type: 'temperature',
    group: 'frame',
    groupLabelKey: 'workbench.group.frame',
    targetScope: 'frame',
    id: 'struct.load.apply.temperature',
    titleKey: 'workbench.load.apply.frameTemperature',
    order: 31,
    size: 'small',
    // 温度：杆件 + 上下两条不同温度的波纹线（与框架均布箭头明显不同）。
    icon: loadApplyIcon(
      '<path d="M4 8h13M4 16h13"/><path d="M17 8c2 0 3 1 3 2s-1 2-3 2"/>' +
        '<path d="M20 12v5"/><circle cx="20" cy="19" r="1.5"/>',
    ),
  },
  {
    type: 'strain',
    group: 'frame',
    groupLabelKey: 'workbench.group.frame',
    targetScope: 'frame',
    id: 'struct.load.apply.strain',
    titleKey: 'workbench.load.apply.frameStrain',
    order: 32,
    size: 'small',
    // 应变：杆件两端箭头朝内（预压）/ 中间标注 ε，与温度区分。
    icon: loadApplyIcon(
      '<path d="M4 12h16"/><path d="M8 8l-4 4 4 4M16 8l4 4-4 4"/><path d="M12 7v10"/>',
    ),
  },
  {
    // P6.6：跨内集中力（产品变通：在荷载位置打断构件 + 结点荷载）。
    // 与框架荷载同组，但类型锁定为 `span-point`——它不是文档 `Load` 的一种，
    // 在对话框里换成线荷载会把"自动打断"这件事丢掉。
    type: SPAN_POINT_TYPE,
    group: 'frame',
    groupLabelKey: 'workbench.group.frame',
    targetScope: 'frame',
    id: 'struct.load.apply.span-point',
    titleKey: 'workbench.load.apply.span-point',
    order: 33,
    size: 'small',
    // 集中力：杆件 + 跨中向下箭头 + 打断小竖线（表示"在此处打断"）。
    icon: loadApplyIcon(
      '<path d="M3 5h18"/><path d="M4 21h18"/><path d="M12 8v9"/>' +
        '<path d="M8 13l4 4 4-4"/><path d="M12 4v2" stroke-dasharray="1 2"/>',
    ),
  },
  {
    type: 'surface',
    group: 'surface',
    groupLabelKey: 'workbench.group.surface',
    targetScope: 'surface',
    surfaceTransferMode: 'shell',
    id: 'struct.load.apply.surface',
    titleKey: 'workbench.load.apply.surface',
    order: 40,
    size: 'large',
    icon: loadApplyIcon(
      '<path d="M3 4h18v16H3z"/><path d="M8 8v8M12 8v8M16 8v8"/>',
    ),
  },
  {
    // 面导荷载：到框架 / 到节点在对话框里选择；不再把面自身单元和导荷
    // 混在同一入口。仍是一条 surface 荷载，只是 transfer 目标固定在后两者。
    type: 'surface',
    group: 'surface',
    groupLabelKey: 'workbench.group.surface',
    targetScope: 'surface',
    surfaceTransferMode: 'frames-or-joints',
    id: 'struct.load.apply.surface-transfer',
    dialogId: 'struct-workbench.loads.apply.surface-transfer',
    titleKey: 'workbench.load.apply.surfaceTransfer',
    order: 41,
    size: 'small',
    icon: loadApplyIcon(
      '<path d="M3 4h10v16H3z"/><path d="M13 12h7M17 9l3 3-3 3"/>',
    ),
  },
  {
    type: 'temperature',
    group: 'surface',
    groupLabelKey: 'workbench.group.surface',
    targetScope: 'surface',
    id: 'struct.load.apply.surface.temperature',
    dialogId: 'struct-workbench.loads.apply.surface-temperature',
    titleKey: 'workbench.load.apply.surfaceTemperature',
    order: 42,
    size: 'small',
    icon: loadApplyIcon(
      '<path d="M3 4h18v16H3z"/><path d="M7 16c2-3 4-3 6 0s4 3 6 0"/>' +
        '<path d="M12 6v6M10 8h4"/>',
    ),
  },
  {
    type: 'strain',
    group: 'surface',
    groupLabelKey: 'workbench.group.surface',
    targetScope: 'surface',
    id: 'struct.load.apply.surface.strain',
    dialogId: 'struct-workbench.loads.apply.surface-strain',
    titleKey: 'workbench.load.apply.surfaceStrain',
    order: 43,
    size: 'small',
    icon: loadApplyIcon(
      '<path d="M3 4h18v16H3z"/><path d="M7 12h10M9 9l-3 3 3 3M15 9l3 3-3 3"/>',
    ),
  },
  {
    // P5.2：实体面压力（按**面编号** + q，正 q 沿外法向）。与面荷载同组
    // （都是"面上的压力"），但类型锁定为 face-pressure——它只作用于体块，
    // 在对话框里换成 surface 会把面编号语义丢掉。
    type: 'face-pressure',
    // P5.2：实体面压力只作用于体块，按面编号 1–6/1–4 + q 定方向；它不是
    // 面（壳）荷载。放进独立「体块荷载」组，避免用户误以为可施加到板上。
    group: 'solid',
    groupLabelKey: 'workbench.group.solid',
    targetScope: 'solid',
    id: 'struct.load.apply.face-pressure',
    titleKey: 'workbench.load.apply.face-pressure',
    order: 50,
    size: 'small',
    icon: loadApplyIcon(
      '<path d="M4 4h16v16H4z"/><path d="M12 8v8M8 12l4 4 4-4"/>' +
        '<path d="M2 12h2M20 12h2" stroke-dasharray="1 2"/>',
    ),
  },
  {
    // 温度原先由框架组承担框架 / 面 / 体块三种目标；现在按目标拆开后，
    // 体块的均匀温度也需要独立入口，否则会丢掉既有能力。
    type: 'temperature',
    group: 'solid',
    groupLabelKey: 'workbench.group.solid',
    targetScope: 'solid',
    id: 'struct.load.apply.solid.temperature',
    dialogId: 'struct-workbench.loads.apply.solid-temperature',
    titleKey: 'workbench.load.apply.solidTemperature',
    order: 51,
    size: 'small',
    icon: loadApplyIcon(
      '<path d="M4 7l8-4 8 4-8 4-8-4z"/><path d="M4 7v9l8 4 8-4V7"/>' +
        '<path d="M11 15v3M9 16h4"/>',
    ),
  },
]

/**
 * 按 APPLY_LOAD_ENTRIES 生成「施加荷载」命令（节点 / 框架 / 面 / 体块）。
 *
 * 拆成导出工厂是为了能在客户端测试里**直接验证 run() 的契约**：
 * 打开对话框时传了哪个 `initialType` / `lockType`、目标是否来自 store 选中、
 * 锁定态是否零写请求。生产注册走 `registerApplyLoadCommands`，只负责登记。
 *
 * @param {{
 *   api: object,
 *   source?: object,
 *   store?: object,
 *   openLoad?: typeof openLoadEditorDialog,
 * }} options
 * @returns {object[]}
 */
export function createApplyLoadCommands({
  api,
  source,
  store: stateStore = store,
  openLoad = openLoadEditorDialog,
} = {}) {
  const canApply =
    source !== undefined &&
    source !== null &&
    typeof source.document === 'function' &&
    typeof source.saveLoad === 'function' &&
    typeof source.savePattern === 'function' &&
    typeof source.applyLoad === 'function'
  const missingReason = () => t('workbench.define.missing.loads')
  /**
   * 当前选择对某类型荷载的兼容目标数（P6.5 §4：命令 enabled 由选择决定）。
   *
   * 每次调用现算：选择是界面状态、文档会被 AI / 其它面板改，把结果缓存在命令
   * 对象上迟早过期。对畸形选择 / 无文档返回 0（按钮灰着比点开一个空窗口好）。
   */
  const compatibleCount = (type, options) => {
    const state = stateStore?.state
    let document_
    try {
      document_ = typeof source?.document === 'function' ? source.document() : state?.document
    } catch {
      document_ = state?.document
    }
    if (document_ === undefined || document_ === null) return 0
    const selectionSet = state?.selectionSet ?? { members: [], nodes: [] }
    // 命令 enabled 只需要兼容目标数：走不生成 skippedReasons 文案的轻量路径
    // （与 resolveSelectionTargets 的 compatible 同语义，见其文档注释）。
    return countCompatibleSelection(document_, selectionSet, type, options)
  }
  const selectionReason = (type, options) => {
    const state = stateStore?.state
    const selectionSet = state?.selectionSet ?? { members: [], nodes: [] }
    const memberCount = Array.isArray(selectionSet.members) ? selectionSet.members.length : 0
    const nodeCount = Array.isArray(selectionSet.nodes) ? selectionSet.nodes.length : 0
    if (memberCount === 0 && nodeCount === 0) {
      return t('workbench.loads.selection.empty')
    }
    return noCompatibleSelectionText(type, options)
  }
  return APPLY_LOAD_ENTRIES.map((entry) => {
    const options = {
      ...(entry.targetScope === undefined ? {} : { targetScope: entry.targetScope }),
      ...(entry.surfaceTransferMode === undefined
        ? {}
        : { surfaceTransferMode: entry.surfaceTransferMode }),
    }
    return {
      id: entry.id,
      title: () => t(entry.titleKey),
      tab: 'load',
      group: entry.group,
      groupLabel: () => t(entry.groupLabelKey),
      order: entry.order,
      size: entry.size,
      icon: entry.icon,
      enabled: () => canApply && compatibleCount(entry.type, options) > 0,
      disabledReason: () =>
        canApply ? selectionReason(entry.type, options) : missingReason(),
      run() {
        if (
          !guardDialogEntry(
            stateStore?.state,
            'dialog-save',
            (message, kind) => api.notify?.(message, kind),
          )
        ) {
          return
        }
        try {
          openLoad(api, {
            source,
            store: stateStore,
            initialType: entry.type,
            lockType: true,
            ...options,
            ...(entry.dialogId === undefined ? {} : { dialogId: entry.dialogId }),
            dialogTitle: t(entry.titleKey),
            // 打开这一刻的**选择快照**：之后视口再点选不影响本次（P6.5 §1）。
            selectionSet: {
              members: [...(stateStore?.state?.selectionSet?.members ?? [])],
              nodes: [...(stateStore?.state?.selectionSet?.nodes ?? [])],
            },
            // 旧字段保留给只认单对象的调用方（例如宿主降级版本）。
            target: stateStore?.state?.selection ?? undefined,
            onChanged: () => stateStore?.refresh?.(),
          })
        } catch (error) {
          api.notify?.(
            t('workbench.dialog.open-failed.load', {
              message: error instanceof Error ? error.message : String(error),
            }),
            'error',
          )
        }
      },
    }
  })
}

/**
 * 注册「施加荷载」命令（荷载页的节点 / 框架 / 面 / 体块组）。
 *
 * 骨架占位 `struct.load.apply` 已从 `ribbon-skeleton.js` 删除；若合并到仍有
 * 占位的主分支，`registerRibbonCommands` 会显式报告重复 id，其余命令照常装配。
 *
 * 数据源没有 `saveLoad` / `savePattern` 时这些入口都禁用并给可操作原因：点开一个
 * 永远保存失败的窗口，比按钮灰着更糟。
 */
function registerApplyLoadCommands(api, source, disposers) {
  const register = api.registerRibbonCommand
  if (typeof register !== 'function') return
  registerRibbonCommands(api, createApplyLoadCommands({ api, source }), {
    label: '施加荷载',
    disposers,
  })
  const signatureOf = () => {
    const state = store.state ?? {}
    const members = idListKey(state.selectionSet?.members)
    const nodes = idListKey(state.selectionSet?.nodes)
    const docMembers = Array.isArray(state.document?.members) ? state.document.members.length : 0
    return `${members}|${nodes}|${docMembers}|${state.locked === true}|${state.solving === true}`
  }
  let lastSignature = signatureOf()
  const unsubscribe = store.subscribe(() => {
    const next = signatureOf()
    if (next === lastSignature) return
    lastSignature = next
    ;(api?.shell?.ribbon?.refresh ?? api?.refreshRibbon)?.()
  })
  if (typeof unsubscribe === 'function') disposers.push(unsubscribe)
}

/**
 * 把一组命令注册进功能区，**一条失败不拖垮其余**。
 *
 * ## 为什么必须 try/catch
 *
 * `examples/bio-demo-web/public/ribbon-skeleton.js` 里仍有同 id 的骨架占位，
 * 而功能区对重复 id 直接抛错（这正是占位机制的提醒）。那个文件不归本插件
 * 所有，由主分支在合并时删除；在此之前：
 *
 *  - 捕获重复 id 并**显式提示要删哪些占位**，不静默跳过；
 *  - 其余命令照常装配——一条命令注册失败不该让整个工作台消失。
 *
 * @param {object} api
 * @param {object[]} commands
 * @param {{ label: string, disposers: (() => void)[] }} options
 * @returns {object[]} 注册失败的 `{ id, error }`
 */
function registerRibbonCommands(api, commands, { label, disposers }) {
  const register = api.registerRibbonCommand
  if (typeof register !== 'function') {
    // 功能区是可选平台能力：没有它的宿主（测试替身 / 嵌入式装配）照常跑面板。
    return []
  }
  const failed = []
  for (const command of commands) {
    try {
      disposers.push(register(command))
    } catch (error) {
      failed.push({ id: command.id, error })
    }
  }
  if (failed.length > 0) {
    const first = failed[0]
    api.notify?.(
      `${label}命令注册失败（${failed.map((item) => item.id).join('、')}）：` +
        `${first.error instanceof Error ? first.error.message : String(first.error)}。` +
        '骨架占位（ribbon-skeleton.js）仍在时，合并到主分支时删除对应占位即可。',
      'error',
    )
  }
  return failed
}

/**
 * 注册一条**状态栏常驻状态项**（P7.14：求解状态 / 模型锁）。
 *
 * 状态栏是可选平台能力：没有 `registerStatusItem` 的宿主（测试替身 /
 * 嵌入式装配）照常跑功能区与面板，不因为注册不了状态项就中断装配。
 * 但**重复 id 是真错**（骨架占位或别的插件占了同一个 id）：显式提示，
 * 与 `registerRibbonCommands` 同一口径。
 *
 * @param {object} api
 * @param {object} item `bio-ui` 的 StatusItem
 * @param {{ label: string, disposers: (() => void)[] }} options
 * @returns {object|null} 注册成功时返回 `{ update, dispose }`
 */
function registerStatusItem(api, item, { label, disposers }) {
  const register = api.registerStatusItem
  if (typeof register !== 'function') return null
  try {
    const handle = register(item)
    disposers.push(() => handle.dispose())
    return handle
  } catch (error) {
    api.notify?.(
      `${label}状态项注册失败：${error instanceof Error ? error.message : String(error)}`,
      'error',
    )
    return null
  }
}

export const workbenchClient = {
  id: 'bio-plugin-struct-workbench',
  apply(api) {
    // 底栏三张表（P272）：有 dock 的宿主把「结果表 / 校验问题 / 消息」注册成
    // 与 AI 助手并列的 dock 标签；旧宿主没有 `registerDockTab`，仍注册 bottom
    // 面板（面板内部标签条保留），命令入口照旧可用。
    //
    // 放在这里（而不是数组末尾）是为了让旧宿主的面板注册顺序与 P272 前一致：
    // 右栏「分析」段（工况树）仍然排在本面板之后。
    const disposeTablesDock = registerTablesDockTabs(api, store)
    const disposers = [
      api.registerPanel(modelTreePanel),
      api.registerPanel(propertiesPanel),
      api.registerPanel(resultsPanel),
      disposeTablesDock === null ? api.registerPanel(tablesPanel) : disposeTablesDock,
      // 右栏「分析」段唯一的面板：工况树 + 状态表（P3）。旧「荷载」面板已按
      // 用户裁决移除，组内只剩这一块，段标题下拉自然不再出现。
      api.registerPanel(caseTreePanel),
    ]

    // 四个材料设计插件共用的「构件设计」页签：页签归工作台，命令由各设计插件
    // 以材料分组注册。没有命令时 Ribbon 自动隐藏，因此没有设计插件时不会
    // 留下空页签；禁用某一个设计插件只隐藏对应材料分组。
    if (typeof api.registerRibbonTab === 'function') {
      try {
        disposers.push(api.registerRibbonTab({
            id: MEMBER_DESIGN_TAB_ID,
            title: t('workbench.tab.member-design'),
            order: 1000,
          }))
      } catch (error) {
        api.notify?.(
          t('workbench.warn.tab-register-failed', {
            message: error instanceof Error ? error.message : String(error),
          }),
          'error',
        )
      }
    }

    // 面板里的编辑按钮需要 `openDialog` / `notify`：显式注入，不靠全局变量。
    store.setApi(api)
    // 界面语言切换后重画面板：面板文案在渲染时读 `t()`，但没有别的触发点。
    // 平台切 tab/功能区时不会通知插件；这条订阅让模型树/属性/结果面板一起换语言。
    disposers.push(subscribeLocale(() => store.repaint()))

    // ── 选择服务 `bio.selection.v1`（生产者侧）─────────────────
    //
    // 结构的选择是 store 级状态（主选中 `selection` + 视口集合 `selectionSet`），
    // 与数据源是否已连上无关：即使面板在等数据源，用户仍可在模型树里选中行。
    // 因此这条发布放在 `resolveSource` 之前；订阅由服务内部转成"选择真变了才
    // 通知"（store 的求解进度/消息也会 emit）。
    const selectionServices = api.services
    const canProvideSelection =
      selectionServices !== undefined &&
      selectionServices !== null &&
      typeof selectionServices.provide === 'function'
    if (canProvideSelection) {
      const selectionService = createSelectionService({
        getState: () => store.state,
        subscribe: (listener) => store.subscribe(listener),
      })
      disposers.push(() => selectionService.dispose())
      try {
        disposers.push(selectionServices.provide(BIO_SELECTION_SERVICE_ID, selectionService))
      } catch (error) {
        // 同 id 被别的插件占用 / 注册表坏了：如实告警，不假装已发布。
        selectionService.dispose()
        api.notify?.(
          t('workbench.warn.selection-service-publish-failed', {
            id: BIO_SELECTION_SERVICE_ID,
            message: error instanceof Error ? error.message : String(error),
          }),
          'error',
        )
      }
    } else {
      // 旧宿主：面板/命令/选择照旧，只是 AI 助手拿不到结构当前选择。
      api.notify?.(t('workbench.warn.services-missing'), 'warn')
    }

    const resolvedSource = resolveSource(api)
    if (resolvedSource === undefined) {
      // "没连上"必须说出来：空白面板会被误读成"模型里没有东西"。
      api.notify?.(t('workbench.warn.no-source'), 'info')
      api.setStatus?.(t('workbench.warn.no-source-status'))
      return () => {
        for (const dispose of disposers) dispose()
      }
    }

    // 形状注册表：属性面板 / 模型树的截面摘要（A / I / J / EA…）与定义对话框
    // 共用同一份 `section-shapes` 公式。这里在装配时**主动加载一次**，否则
    // 打开一份已有 v8 工程时，在用户点开定义对话框之前属性面板只能显示 `—`。
    // 失败只记录，不影响面板（后续打开对话框会重试）。
    void ensureSectionShapeRegistry(loadSectionShapesFromVendor).then((loaded) => {
      if (loaded === null) return
      try {
        store.refresh()
      } catch (error) {
        console.warn('[bio-workbench-client] 截面注册表就绪后重画面板失败', error)
      }
    })

    // 模型锁的**兜底闸门**：所有服务面写方法（save* / generate* / undo）经此
    // 包装；锁定期间它们直接返回失败，原方法一次都不调用（因此零写请求）。
    // 命令/对话框里的显式检查负责"在入口就解释"，这一层负责"漏了也发不出去"。
    const source = withModelLock(resolvedSource, {
      isLocked: () => store.state.locked === true,
      // 求解期间同样禁止写：服务端 `edit()` 会拒绝，客户端先给可读原因。
      isSolving: () =>
        store.state.solving === true || store.state.analysisStatus?.phase === 'solving',
    })

    try {
      disposers.push(store.connect(source))
    } catch (error) {
      api.notify?.(
        t('workbench.warn.source-invalid', {
          message: error instanceof Error ? error.message : String(error),
        }),
        'error',
      )
    }

    // 「模型 → 编辑 → 锁定模型」：会话级模型锁。P7.14 起入口搬到状态栏，
    // 这里不再注册功能区按钮；动作实现仍在 model-lock.js（见下面的状态项）。
    registerDefinitionCommands(api, source, disposers)

    // 需求 8：「释放」开关（视图页签「框架与索」组）。本插件只负责按钮与窗口事件，
    // 渲染与状态在视口（`bio:struct-show-releases` / `detail = { visible }`）。
    const releaseDisplay = createReleaseDisplayCommand({ api })
    registerRibbonCommands(api, [releaseDisplay.command], { label: '释放显示', disposers })
    disposers.push(releaseDisplay.dispose)
    // 刷新页面后按钮按 localStorage 恢复按下态，把同一意图补发一次，视口
    // 若已装配就能立刻画出释放标记（视口侧自己也会持久化，两处一致）。
    releaseDisplay.sync()
    registerCaseDefinitionCommands(api, source, disposers)
    registerApplyLoadCommands(api, source, disposers)

    // 对象页签（P349）：节点 / 框架 / 面 / 体块 / 连接五组属性指定。
    // 命令只处理**当前选择**；右栏属性面板保持只读（编辑全部走功能区，
    // 见 `docs/ribbon-assign-tab.md` 的 P349 更新）。旧「指定」页不再注册
    // 命令，平台空页签会自动从 DOM 消失。
    const assignCommands = createAssignCommands({ api, source, store })
    registerRibbonCommands(api, assignCommands.commands, { label: '对象属性指定', disposers })
    disposers.push(assignCommands.dispose)

    const groupCommands = createGroupCommands({ api, source, store })
    registerRibbonCommands(api, groupCommands.commands, { label: '编组', disposers })
    disposers.push(groupCommands.dispose)

    // P7.9 三维变换：移动… / 旋转…（建模页「变换」组）。选中构件 / 节点 / 连接
    // 后启用；判定与写文档全在服务端（预览 dryRun、应用 transform），客户端
    // 只收集数值参数——节点共享/拆开的计数不能两边各算一份。
    const transformCommands = createTransformCommands({ api, source, store })
    registerRibbonCommands(api, transformCommands.commands, { label: '三维变换', disposers })
    disposers.push(transformCommands.dispose)

    // 「编辑」组的撤销 / 重做：排在模型页各组最前。
    // 历史状态由服务端快照的 `history` 提供（按钮 enabled），这里的命令
    // 只负责"锁定拦截 → 发请求 → 提示 → 重读快照"。
    const historyCommands = createHistoryCommands({ api, source, store })
    registerRibbonCommands(api, historyCommands.commands, { label: '编辑（撤销/重做）', disposers })

    // ── 「分析」/「荷载」/「定义库」/「文件」页真命令 ───────────────
    const analysis = createAnalysisCommands({ api, source, store })
    registerRibbonCommands(api, analysis.commands, { label: '分析', disposers })

    // 截面分析（P3-A）：挂在**框架页「截面」组**（跟在「框架截面…」后面），
    // 不进求解器、不改文档——纯浏览器侧的纤维截面 M-φ / PM 计算。
    // 引擎按需动态加载（服务端下发的 bio-struct-analysis 构建产物）。
    const sectionAnalysis = createSectionAnalysisCommand({ api, store })
    registerRibbonCommands(api, [sectionAnalysis.command], { label: '截面分析', disposers })

    // ── 状态栏常驻状态项（P7.14）：求解状态 + 模型锁 + 单位（P161） ──
    //
    // 三条都是"跨页常驻的事实"：在任意页签都能看到算没算过、能不能改模型、
    // 当前显示单位。它们不再占功能区按钮（求解组省出一条命令位，锁定按钮也
    // 不必切回模型页）；文案/颜色是函数，store 一变化就 `update()`——外壳只
    // 重建各自那个按钮。单位项与 store 无关，但同样挂在这个刷新循环里，
    // 切语言时外壳自己也刷一次，两处都幂等。
    const statusHandles = [
      registerStatusItem(api, analysis.statusItem, { label: '求解状态', disposers }),
      registerStatusItem(api, createModelLockStatusItem({ api, store }), {
        label: '模型锁',
        disposers,
      }),
      registerStatusItem(api, createUnitsStatusItem(), { label: '单位', disposers }),
      // P339：锁定按钮右侧的选择分类计数（节点 / 框架 / 面 / 体块）。
      registerStatusItem(api, createSelectionStatusItem({ store }), {
        label: '选中数量',
        disposers,
      }),
    ].filter((handle) => handle !== null)
    if (statusHandles.length > 0 && typeof store?.subscribe === 'function') {
      disposers.push(
        store.subscribe(() => {
          for (const handle of statusHandles) {
            try {
              handle.update()
            } catch (error) {
              console.warn('[bio-workbench-client] 状态栏状态项刷新失败', error)
            }
          }
        }),
      )
    }

    // 「结果」页的工况/组合选择器：选项来自 `run.result.cases`，切换通过
    // `bio:struct-set-case` 交给视口（本插件不直接依赖 bio-plugin-struct）。
    const caseCommands = createCaseCommands({ api, store })
    registerRibbonCommands(api, caseCommands.commands, { label: '结果（工况/组合）', disposers })
    disposers.push(() => caseCommands.dispose())

    // 荷载命令：定义页的「荷载样式…」与荷载页的「删除荷载」；组合的自动生成
    // 入口在「定义荷载组合」对话框内。工况/组合的定义入口只在
    // `registerCaseDefinitionCommands` 一处。
    const loads = createLoadCommands({ api, source, store })
    registerRibbonCommands(api, loads.commands, { label: '荷载', disposers })

    const libraryCommands = createLibraryCommands({ api, source, store })
    registerRibbonCommands(api, libraryCommands, { label: '定义库', disposers })

    // 「文件」页（打开/保存/另存为/导入/导出）直接对接文件页 HTTP 端点；
    // 失败文案原样透出服务端 message（见 file-commands.js 文件头）。
    // 骨架里没有文件页占位，这里不存在 id 冲突；若宿主重复注册，注册器会告警。
    const fileCommands = createFileCommands({ api, source, store })
    registerRibbonCommands(api, fileCommands.commands, { label: '文件', disposers })

    // 需求 9：结果页签按"有没有可用且未过期的结果"、构件设计页签按"有没有文档"
    // 启用或禁用；忽略荷载 warning 不再禁用设计页签（ADR-0091）。
    // 判据复用 store 的 `stale` + 结果内容（见 `result-tabs.js`），不另算哈希；
    // 订阅 store 后，求解完成 / 文档编辑 / 切换文档都会自动恢复或重新禁用。
    const resultTabGate = createResultTabGate({ api, store })
    disposers.push(() => resultTabGate.dispose())

    // 「结果 → 结果表」命令在 bio-plugin-struct 里（视图命令与它同一页），
    // 但表标签属于本插件的底栏面板：用一条平台窗口事件把两边接起来。
    // 命令侧只有在 `detail.handled === true` 时才认为切换成功，否则提示用户
    // 自己点底栏——**不假装切了**。
    if (typeof window !== 'undefined' && typeof window.addEventListener === 'function') {
      // 工况树右键「运行此工况」→ 分析命令（busy 闸门与状态栏都在那边）。
      // 用窗口事件而不是让工况树直接调 `source.run`：并发闸门只有
      // `createAnalysisCommands` 里有，绕过去会出现两次并行求解请求。
      const onRunCase = (event) => {
        const detail = event?.detail
        if (detail === null || typeof detail !== 'object') return
        if (typeof detail.caseName !== 'string' || detail.caseName === '') return
        detail.handled = true
        void analysis.solveCase(detail.caseName)
      }
      window.addEventListener(RUN_CASE_EVENT, onRunCase)
      disposers.push(() => window.removeEventListener(RUN_CASE_EVENT, onRunCase))

      const onShowTableTab = (event) => {
        const detail = event?.detail
        if (detail === null || typeof detail !== 'object') return
        if (detail.tab !== RESULT_TABLE_TAB) return
        if (showTablesTab(api, RESULT_TABLE_TAB)) detail.handled = true
      }
      window.addEventListener(SHOW_TABLE_TAB_EVENT, onShowTableTab)
      disposers.push(() => window.removeEventListener(SHOW_TABLE_TAB_EVENT, onShowTableTab))

      // 视口选择 → 属性/树/表：框选、Shift 追加、Ctrl 切换都会广播集合。
      // 主选中由 store 自己算（最后加入的构件），三个面板读同一份快照。
      const onViewportSelection = (event) => {
        store.setViewportSelection(event?.detail)
      }
      window.addEventListener(STRUCT_SELECTION_EVENT, onViewportSelection)
      disposers.push(() =>
        window.removeEventListener(STRUCT_SELECTION_EVENT, onViewportSelection),
      )

      // M3：窗口拖放 → 项目 JSON 打开。只消费 `.json`，其它文件交回宿主
      // 显示“当前工作台不支持”，避免把 DXF/3DM 当成项目文档误报解析错误。
      const onFileDropped = (event) => {
        const detail = event?.detail
        if (detail === null || typeof detail !== 'object') return
        if (detail.handled === true) return
        const source = detail.source
        const fileName =
          (typeof source?.name === 'string' && source.name) ||
          (typeof detail.name === 'string' ? detail.name : '')
        if (!/\.json$/iu.test(fileName)) return
        detail.handled = true
        void fileCommands.openDropped(source)
      }
      window.addEventListener('bio:file-dropped', onFileDropped)
      disposers.push(() => window.removeEventListener('bio:file-dropped', onFileDropped))
    }

    return () => {
      for (const dispose of disposers) dispose()
    }
  },
}

export default workbenchClient
