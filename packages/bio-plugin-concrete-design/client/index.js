/**
 * 混凝土设计插件的**客户端模块**：独立 Ribbon「混凝土」，结果走对话框。
 *
 * | 命令 | 行为 |
 * |---|---|
 * | `concrete.preferences` | 首选项对话框（规范版本固定、混凝土/钢筋、保护层、默认配筋率、D/C） |
 * | `concrete.groups` | 设计组（组名 + 构件集合） |
 * | `concrete.overrides` | 构件覆盖项（三层继承表 + 恢复） |
 * | `concrete.run` | **运行验算**（只由用户点击；AI 工具不暴露） |
 * | `concrete.results` | 打开结果对话框（结果表页签） |
 * | `concrete.cloud` | 三维视口 D/C 云图（P331；旧宿主退回结果对话框的云图页签） |
 * | `concrete.export` | 导出 CSV / Markdown / HTML |
 * | `concrete.limits` | 范围与限制 |
 *
 * **不注册右栏面板**：结果只在对话框里看，右栏不出现「混凝土设计」标签。
 * 禁用插件后这些命令、对话框与 Ribbon 标签一起消失（客户端模块不加载），
 * 基础结构插件完全不受影响。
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
import { openExportDialog, openGroupsDialog, openMemberPickerDialog, openPreferencesDialog } from './dialogs.js'
import { openConcreteResultsDialog, runConcreteDesign } from './panel.js'
import { CONCRETE_DC_PROVIDER_ID, registerConcreteDcProvider } from './result-color.js'
import { ensureStyles } from './ui.js'

export const PLUGIN_ID = 'bio-plugin-concrete-design'
export const CONCRETE_TAB_ID = 'concrete'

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
const ICON_RESULT =
  '<svg viewBox="0 0 24 24" width="24" height="24" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">' +
  '<path d="M4 20V4M4 20h16"/><path d="M7 16v-4M11 16V8M15 16v-6M19 16v-2"/></svg>'
const ICON_CLOUD =
  '<svg viewBox="0 0 24 24" width="24" height="24" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">' +
  '<path d="M4 6h16M4 12h16M4 18h16"/><path d="M7 6v12M17 6v12" stroke-dasharray="2 4"/></svg>'
const ICON_EXPORT =
  '<svg viewBox="0 0 24 24" width="24" height="24" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">' +
  '<path d="M12 3v12M7 10l5 5 5-5"/><path d="M4 19h16"/></svg>'
const ICON_LIMITS =
  '<svg viewBox="0 0 24 24" width="24" height="24" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">' +
  '<circle cx="12" cy="12" r="9"/><path d="M12 8v5M12 16h.01"/></svg>'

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
    if (api === null || typeof api !== 'object' || typeof api.shell?.registerRibbonTab !== 'function') {
      throw new Error('bio-plugin-concrete-design: host facade must provide api.shell.registerRibbonTab(command)')
    }
    ensureStyles(api)
    const disposers = []
    // P331：真正注册 `concrete.dc` provider（不再是探测/预留）。注册在前：
    // 基础功能区下一次 sync 就会出现「结果云图 · 混凝土 D/C」按钮。
    disposers.push(registerConcreteDcProvider())
    disposers.push(
      api.shell.registerRibbonTab({
        id: CONCRETE_TAB_ID,
        title: '混凝土',
        // 排在钢结构（1000）之后，保证独立页签在最右；平台页签最大 order=80。
        order: 1001,
        empty: {
          title: '暂无混凝土命令',
          hint: '请先装配 bio-plugin-concrete-design 并在其首选项里设置设计参数。',
        },
      }),
    )
    const command = (spec) => {
      disposers.push(api.shell.registerRibbonCommand({ tab: CONCRETE_TAB_ID, ...spec }))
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
      events: ['bio:concrete-changed', 'bio:struct-solved', 'bio:document-replaced'],
      onChange: () => api.shell?.ribbon?.refresh?.(),
    })
    disposers.push(() => designState.dispose())
    void designState.refresh()
    command({
      id: 'concrete.preferences',
      title: '首选项',
      group: 'concrete-settings',
      groupLabel: '设计参数',
      order: 10,
      size: 'large',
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
      group: 'concrete-settings',
      order: 11,
      size: 'large',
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
      group: 'concrete-settings',
      order: 12,
      size: 'large',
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
      group: 'concrete-design',
      groupLabel: '设计',
      order: 40,
      size: 'large',
      icon: ICON_RUN,
      hint: '用户点击触发；读最近一次成功求解结果，不做求解',
      // P331：只在**有未过期求解结果**时可点；没有就禁用并说明先去分析页求解。
      enabled: () => runDisabledReasonOf(designState.get()) === null,
      disabledReason: () => runDisabledReasonOf(designState.get()) ?? '',
      // P331 用户裁决：运行验算**直接开始**，不再自动弹结果对话框。成功/失败
      // 都由 `runConcreteDesign` 给 toast 摘要；要看明细再点「结果表」。
      run: async () => {
        await runConcreteDesign(api)
        void designState.refresh()
      },
    })
    command({
      id: 'concrete.results',
      title: '结果表',
      group: 'concrete-results',
      groupLabel: '结果',
      order: 50,
      size: 'large',
      icon: ICON_RESULT,
      hint: '构件/站/组合/N/M/V/As/Asv-s/ρ/D-C/控制判据/条文',
      run: () => showResults(api, 'table'),
    })
    command({
      id: 'concrete.cloud',
      title: 'D/C 云图',
      group: 'concrete-results',
      order: 51,
      size: 'large',
      icon: ICON_CLOUD,
      // P331：没有未过期的验算结果时禁用（"请先运行验算" / "结果已过期"）。
      enabled: () => cloudDisabledReasonOf(designState.get()) === null,
      disabledReason: () => cloudDisabledReasonOf(designState.get()) ?? '',
      // P331：优先在三维视口里按控制 D/C 着色（与位移结果同一套色阶/色条）；
      // 旧宿主没有 `api.structResultView` 时退回宽对话框的 D/C 云图页签。
      hint: '在三维视图中按构件控制 D/C 着色（带色条）；旧宿主退回立面/平面投影',
      run: () => {
        if (!switchToCloudView(api, CONCRETE_DC_PROVIDER_ID)) showResults(api, 'cloud')
      },
    })
    command({
      id: 'concrete.export',
      title: '导出报告',
      group: 'concrete-results',
      order: 52,
      size: 'small',
      icon: ICON_EXPORT,
      hint: 'CSV / Markdown / HTML（含依据、限制、逐站结果）',
      run: () => {
        openExportDialog(api).catch((error) =>
          api.notify?.(`打开导出失败：${error instanceof Error ? error.message : String(error)}`, 'error'),
        )
      },
    })
    command({
      id: 'concrete.limits',
      title: '范围与限制',
      group: 'concrete-results',
      order: 53,
      size: 'small',
      icon: ICON_LIMITS,
      hint: '首版支持/不适用清单；运行验算后也可在结果对话框「体系/限制」查看',
      run: () => showResults(api, 'system'),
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
