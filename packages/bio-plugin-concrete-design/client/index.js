/**
 * 混凝土设计插件的**客户端模块**：共享 Ribbon「构件设计」页签的混凝土分组，结果走对话框。
 *
 * | 命令 | 行为 |
 * |---|---|
 * | `concrete.preferences` | 首选项对话框（规范版本固定、混凝土/钢筋、保护层、默认配筋率、D/C） |
 * | `concrete.groups` | 设计组（组名 + 构件集合） |
 * | `concrete.overrides` | 构件覆盖项（三层继承表 + 恢复） |
 * | `concrete.run` | **运行验算**（只由用户点击；进度对话框 + 完成后自动 D/C 云图） |
 * | `concrete.run-combinations` | **选择组合验算**（只由用户点击；先选组合，再按所选组合运行） |
 * | `concrete.results` | 打开结果对话框（默认控制项；点「查询」才取数） |
 * | `concrete.cloud` | 三维视口 D/C 云图（P331；无 provider/旧宿主给回退提示） |
 * | `concrete.export` | 导出 CSV / Markdown / HTML |
 *
 * **不注册右栏面板**：结果只在对话框里看，右栏不出现「混凝土设计」标签。
 * 禁用插件后这些命令、对话框与「构件设计」页签里的混凝土分组一起消失
 * （客户端模块不加载），基础结构插件完全不受影响。
 *
 * ## P326/P331 resultColorProvider
 *
 * 本插件向基础结构插件的**公开注册表**注册 `concrete.dc` provider（见
 * `result-color.js`）：每根构件的控制 D/C 进三维视口，与位移结果共用同一套
 * 着色/色条/切换。基础包不 import 本插件；禁用本插件后 provider 自动消失。
 * 「D/C 云图」按钮优先通过 facade 的 `api.structResultView` 切到三维视图，
 * 旧宿主没有该 API 时退回原来的二维投影对话框。
 */

import { concreteApi } from './api.js'
import { switchToCloudView } from './cloud-view.js'
import {
  cloudDisabledReasonOf,
  createDesignStateCache,
  runDisabledReasonOf,
} from './command-state.js'
import {
  openExportDialog,
  openGroupsDialog,
  openMemberPickerDialog,
  openPreferencesDialog,
  openRunCombinationsDialog,
} from './dialogs.js'
import { openConcreteResultsDialog, runConcreteDesign } from './panel.js'
import { CONCRETE_DC_PROVIDER_ID, registerConcreteDcProvider } from './result-color.js'
import { ensureStyles } from './ui.js'

export const PLUGIN_ID = 'bio-plugin-concrete-design'
export const MEMBER_DESIGN_TAB_ID = 'member-design'

const ICON_PREFERENCES =
  '<svg viewBox="0 0 24 24" width="24" height="24" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">' +
  '<path d="M4 7h10M18 7h2M4 17h4M12 17h8"/><circle cx="16" cy="7" r="2"/><circle cx="10" cy="17" r="2"/></svg>'
const ICON_GROUP =
  '<svg viewBox="0 0 24 24" width="24" height="24" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">' +
  '<rect x="3" y="4" width="7" height="7" rx="1"/><rect x="14" y="4" width="7" height="7" rx="1"/><rect x="3" y="14" width="7" height="7" rx="1"/><rect x="14" y="14" width="7" height="7" rx="1"/></svg>'
const ICON_OVERRIDE =
  '<svg viewBox="0 0 24 24" width="24" height="24" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">' +
  '<path d="M4 20h4l10-10-4-4L4 16z"/><path d="M13 5l4 4"/><path d="M15 21h5"/></svg>'
const ICON_RUN =
  '<svg viewBox="0 0 24 24" width="24" height="24" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">' +
  '<path d="M7 4l12 8-12 8z"/></svg>'
const ICON_COMBINATIONS =
  '<svg viewBox="0 0 24 24" width="24" height="24" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">' +
  '<path d="M8 6h12M8 12h12M8 18h12"/><path d="M3 6h1M3 12h1M3 18h1"/></svg>'
const ICON_RESULT =
  '<svg viewBox="0 0 24 24" width="24" height="24" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">' +
  '<path d="M4 20V4M4 20h16"/><path d="M7 16v-4M11 16V8M15 16v-6M19 16v-2"/></svg>'
const ICON_CLOUD =
  '<svg viewBox="0 0 24 24" width="24" height="24" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">' +
  '<path d="M4 6h16M4 12h16M4 18h16"/><path d="M7 6v12M17 6v12" stroke-dasharray="2 4"/></svg>'
const ICON_EXPORT =
  '<svg viewBox="0 0 24 24" width="24" height="24" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">' +
  '<path d="M12 15V3M7 8l5-5 5 5"/><path d="M4 19h16"/></svg>'

function showResults(api, tab) {
  try {
    openConcreteResultsDialog(api, { tab })
  } catch (error) {
    api.notify?.(`打开混凝土结果失败：${error instanceof Error ? error.message : String(error)}`, 'error')
  }
}

export default {
  id: PLUGIN_ID,
  apply(api) {
    if (api === null || typeof api !== 'object' || typeof api.shell?.registerRibbonCommand !== 'function') {
      throw new Error('bio-plugin-concrete-design: host facade must provide api.shell.registerRibbonCommand(command)')
    }
    ensureStyles(api)
    const disposers = []
    // P331：真正注册 `concrete.dc` provider（不再是探测/预留）。注册在前：
    // 基础功能区下一次 sync 就会出现「结果云图 · 混凝土 D/C」按钮。
    disposers.push(registerConcreteDcProvider())
    const command = (spec) => {
      disposers.push(api.shell.registerRibbonCommand({ tab: MEMBER_DESIGN_TAB_ID, ...spec }))
    }

    /**
     * 命令可用性缓存（P331）：「运行验算」要求有未过期的结构求解结果，
     * 「D/C 云图」要求有未过期的验算结果。
     *
     * 状态来自服务端权威的 `GET /api/concrete/state`（`analysisReady` /
     * `result` / `resultStale`）。求解完成、文档替换、验算结束、设计参数
     * 变化都会重拉，并 `ribbon.refresh()` 让禁用态实时更新。
     */
    const designState = createDesignStateCache({
      load: () => concreteApi.state(),
      targetWindow: typeof window === 'undefined' ? null : window,
      // P360：解锁删结果后验算结果同时失效，D/C 云图入口必须立刻回到禁用态。
      events: [
        'bio:concrete-changed',
        'bio:struct-solved',
        'bio:struct-set-case',
        'bio:struct-results-cleared',
        'bio:document-replaced',
        'bio:document-opened',
        'bio:struct-workbench-opened',
      ],
      onChange: () => api.shell?.ribbon?.refresh?.(),
    })
    disposers.push(() => designState.dispose())
    void designState.refresh()
    command({
      id: 'concrete.preferences',
      title: '首选项',
      group: 'member-concrete',
      groupLabel: '混凝土',
      order: 20,
      size: 'small',
      icon: ICON_PREFERENCES,
      hint: '规范版本、抗震等级、混凝土/钢筋强度、保护层、默认配筋率、D/C 限值',
      run: () => {
        openPreferencesDialog(api).catch((error) =>
          api.notify?.(`打开首选项失败：${error instanceof Error ? error.message : String(error)}`, 'error'),
        )
      },
    })
    command({
      id: 'concrete.groups',
      title: '设计组',
      group: 'member-concrete',
      order: 21,
      size: 'small',
      icon: ICON_GROUP,
      hint: '组名 + 构件集合（一个构件只属于一个组）',
      run: () => {
        openGroupsDialog(api).catch((error) =>
          api.notify?.(`打开设计组失败：${error instanceof Error ? error.message : String(error)}`, 'error'),
        )
      },
    })
    command({
      id: 'concrete.overrides',
      title: '构件覆盖项',
      group: 'member-concrete',
      order: 22,
      size: 'small',
      icon: ICON_OVERRIDE,
      hint: 'b/h、as、保护层、纵筋/箍筋等级、抗震等级、D/C 限值（优先级最高）',
      run: () => {
        openMemberPickerDialog(api).catch((error) =>
          api.notify?.(`打开覆盖项失败：${error instanceof Error ? error.message : String(error)}`, 'error'),
        )
      },
    })
    command({
      id: 'concrete.run',
      title: '运行验算',
      group: 'member-concrete',
      groupLabel: '混凝土',
      order: 23,
      size: 'large',
      icon: ICON_RUN,
      hint: '用户点击触发；读最近一次成功求解结果，不做求解',
      // P331：只在**有未过期求解结果**时可点；没有就禁用并说明先去分析页求解。
      enabled: () => runDisabledReasonOf(designState.get()) === null,
      disabledReason: () => runDisabledReasonOf(designState.get()) ?? '',
      // P333：点击后先弹**进度反馈对话框**（不确定进度 + 已用时间 + 构件数），
      // 完成自动关闭并 toast；成功后自动切到三维 D/C 云图（无 provider/旧宿主
      // 退回提示）。不再自动弹结果对话框。
      run: async () => {
        await runConcreteDesign(api, {
          memberCount: Array.isArray(designState.get()?.members) ? designState.get().members.length : null,
        })
        void designState.refresh()
      },
    })
    command({
      id: 'concrete.run-combinations',
      title: '选择组合验算…',
      group: 'member-concrete',
      groupLabel: '混凝土',
      order: 24,
      size: 'small',
      icon: ICON_COMBINATIONS,
      hint: '选择本次要验算的组合（可多选）；未选组合不参与结果与 D/C 汇总',
      enabled: () => runDisabledReasonOf(designState.get()) === null,
      disabledReason: () => runDisabledReasonOf(designState.get()) ?? '',
      run: async () => {
        try {
          const state = await concreteApi.state()
          const combinations = Array.isArray(state.combinations) ? state.combinations : []
          if (combinations.length === 0) {
            api.notify?.('当前没有可用的荷载组合：请先在文档中定义组合，并确保组合引用的工况都已完成求解。', 'info')
            return
          }
          const selected = await openRunCombinationsDialog(api, { combinations })
          if (selected === undefined) return
          await runConcreteDesign(api, {
            memberCount: Array.isArray(state.members) ? state.members.length : null,
            combinationNames: selected,
          })
          void designState.refresh()
        } catch (error) {
          api.notify?.(
            `选择验算组合失败：${error instanceof Error ? error.message : String(error)}`,
            'error',
          )
        }
      },
    })
    command({
      id: 'concrete.results',
      title: '结果',
      group: 'member-concrete',
      groupLabel: '混凝土',
      order: 25,
      size: 'small',
      icon: ICON_RESULT,
      hint: '控制项/结果表/D-C 统计/体系限制；打开不取数，点「查询」后才加载',
      run: () => showResults(api),
    })
    command({
      id: 'concrete.cloud',
      title: 'D/C 云图',
      group: 'member-concrete',
      order: 26,
      size: 'small',
      icon: ICON_CLOUD,
      // P331：没有未过期的验算结果时禁用（"请先运行验算" / "结果已过期"）。
      enabled: () => cloudDisabledReasonOf(designState.get()) === null,
      disabledReason: () => cloudDisabledReasonOf(designState.get()) ?? '',
      // P331：优先在三维视口里按控制 D/C 着色（与位移结果同一套色阶/色条）。
      // P333：结果对话框不再有 D/C 云图页签；旧宿主/无 provider 时只给提示。
      hint: '在三维视图中按构件控制 D/C 着色（带色条）；旧宿主提示不支持',
      run: () => {
        if (!switchToCloudView(api, CONCRETE_DC_PROVIDER_ID)) {
          api.notify?.(
            '当前宿主不支持三维 D/C 云图（缺 api.structResultView）；请在结果对话框「D/C 统计」查看分布。',
            'warn',
          )
        }
      },
    })
    command({
      id: 'concrete.export',
      title: '导出报告',
      group: 'member-concrete',
      order: 27,
      size: 'small',
      icon: ICON_EXPORT,
      hint: 'CSV / Markdown / HTML（含依据、限制、逐站结果）',
      run: () => {
        openExportDialog(api).catch((error) =>
          api.notify?.(`打开导出失败：${error instanceof Error ? error.message : String(error)}`, 'error'),
        )
      },
    })
    return () => {
      for (const dispose of disposers.reverse()) {
        try {
          dispose()
        } catch {
          // 卸载阶段各自尽力；一个失败不阻止其它注销。
        }
      }
    }
  },
}
