/**
 * 铝合金结构设计插件的**客户端模块**：共享 Ribbon「构件设计」页签的铝合金分组，结果走对话框。
 *
 * 这是 M0 的「构件设计页签分组」到 M4 的完整界面入口：
 *
 * | 命令 | 行为 |
 * |---|---|
 * | `aluminum.preferences` | 首选项对话框（规范版本固定、K/L/β1/β/限值） |
 * | `aluminum.groups` | 设计组（组名 + 构件集合 + 组级覆盖） |
 * | `aluminum.overrides` | 构件覆盖项（三层继承表 + 恢复） |
 * | `aluminum.run` | **运行验算**（只由用户点击；进度对话框 + 完成后自动 D/C 云图） |
 * | `aluminum.run-combinations` | **选择组合验算**（只由用户点击；先选组合，再按所选组合运行） |
 * | `aluminum.results` | 打开结果对话框（默认控制项；点「查询」才取数） |
 * | `aluminum.cloud` | 三维视口 D/C 云图（P331；无 provider/旧宿主给回退提示） |
 *
 * **不注册右栏面板**（P308 用户裁决）：结果只在对话框里看，右栏不出现
 * 「铝合金结构设计」标签。禁用插件后这些命令、对话框与「构件设计」页签里的
 * 铝合金分组一起消失（客户端模块不加载），基础结构插件完全不受影响。
 */

import { t } from './i18n.js'
import { aluminumApi } from './api.js'
import { switchToCloudView } from './cloud-view.js'
import {
  cloudDisabledReasonOf,
  createDesignStateCache,
  runDisabledReasonOf,
} from './command-state.js'
import {
  openGroupsDialog,
  openMemberPickerDialog,
  openPreferencesDialog,
  openRunCombinationsDialog,
} from './dialogs.js'
import { openAluminumResultsDialog, runAluminumDesign } from './panel.js'
import { ALUMINUM_UTILIZATION_PROVIDER_ID, registerAluminumUtilizationProvider } from './result-color.js'
import { ensureStyles } from './ui.js'

export const PLUGIN_ID = 'bio-plugin-aluminum-design'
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

/**
 * 打开结果对话框。失败不抛给功能区：错误原因写进对话框/通知。
 *
 * @param {object} api
 * @param {'governing'|'table'|'cloud'|'system'} tab
 */
function showResults(api, tab) {
  try {
    openAluminumResultsDialog(api, { tab })
  } catch (error) {
    api.notify?.(t('aluminum.ui.could-not-open-aluminum-results-message', { message: error instanceof Error ? error.message : String(error) }), 'error')
  }
}

export default {
  id: PLUGIN_ID,
  apply(api) {
    if (api === null || typeof api !== 'object' || typeof api.shell?.registerRibbonCommand !== 'function') {
      throw new Error('bio-plugin-aluminum-design: host facade must provide api.shell.registerRibbonCommand(command)')
    }
    ensureStyles(api)
    const disposers = []
    // P326：把「每构件包络最大 D/C」注册成基础视口的**通用结果云图**。
    // 基础结构插件只认 `result-color.js` 的公开契约，不 import 本插件；
    // 禁用本插件后客户端模块不加载，这个 provider 自然消失（基础视口回到
    // 普通构件色）。注册在前：功能区第一次 sync 就能出现「结果云图」按钮。
    disposers.push(registerAluminumUtilizationProvider())
    const command = (spec) => {
      disposers.push(api.shell.registerRibbonCommand({ tab: MEMBER_DESIGN_TAB_ID, ...spec }))
    }

    /**
     * 命令可用性缓存（P331）：「运行验算」要求有未过期的结构求解结果，
     * 「D/C 云图」要求有未过期的验算结果。
     *
     * 状态来自服务端权威的 `GET /api/aluminum/state`（`analysisReady` /
     * `result` / `resultStale`）。求解完成、文档替换、验算结束、设计参数
     * 变化都会重拉，并 `ribbon.refresh()` 让禁用态实时更新——不能等下一次
     * 别的事件顺带刷新。
     */
    const designState = createDesignStateCache({
      load: () => aluminumApi.state(),
      targetWindow: typeof window === 'undefined' ? null : window,
      events: [
        'bio:aluminum-changed',
        'bio:struct-solved',
        'bio:struct-set-case',
        // P360：解锁删结果后验算结果同时失效，D/C 云图入口必须立刻回到禁用态。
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
      id: 'aluminum.preferences',
      title: () => t('aluminum.ui.preferences'),
      group: 'member-aluminum',
      groupLabel: () => t('aluminum.ui.aluminum-alloy'),
      // 同材料 8 个命令共享一个分组；order 同时决定组内顺序和「构件设计」页签内
      // 四个材料分组的排列（钢结构 10s → 混凝土 20s → 铝合金 30s → 木结构 40s）。
      order: 30,
      size: 'small',
      icon: ICON_PREFERENCES,
      hint: t('aluminum.ui.code-version-default-k-l-1-mx-my-d-c-limit'),
      run: () => {
        openPreferencesDialog(api).catch((error) =>
          api.notify?.(t('aluminum.ui.could-not-open-preferences-message', { message: error instanceof Error ? error.message : String(error) }), 'error'),
        )
      },
    })
    command({
      id: 'aluminum.groups',
      title: () => t('aluminum.ui.design-group'),
      group: 'member-aluminum',
      order: 31,
      size: 'small',
      icon: ICON_GROUP,
      hint: t('aluminum.ui.group-name-member-set-group-overrides-a-member-belongs-to-one-group'),
      run: () => {
        openGroupsDialog(api).catch((error) =>
          api.notify?.(t('aluminum.ui.could-not-open-design-groups-message', { message: error instanceof Error ? error.message : String(error) }), 'error'),
        )
      },
    })
    command({
      id: 'aluminum.overrides',
      title: () => t('aluminum.ui.member-overrides'),
      group: 'member-aluminum',
      order: 32,
      size: 'small',
      icon: ICON_OVERRIDE,
      hint: t('aluminum.ui.k-l-1-mx-my-design-section-d-c-limit-highest-priority'),
      run: () => {
        openMemberPickerDialog(api).catch((error) =>
          api.notify?.(t('aluminum.ui.could-not-open-overrides-message', { message: error instanceof Error ? error.message : String(error) }), 'error'),
        )
      },
    })
    command({
      id: 'aluminum.run',
      title: () => t('aluminum.ui.run-design-check'),
      group: 'member-aluminum',
      groupLabel: () => t('aluminum.ui.aluminum-alloy'),
      order: 33,
      size: 'large',
      icon: ICON_RUN,
      hint: t('aluminum.ui.triggered-by-user-click-reads-the-latest-successful-analysis-result'),
      // P331：只在**有未过期求解结果**时可点；没有就禁用并说明先去分析页求解。
      enabled: () => runDisabledReasonOf(designState.get()) === null,
      disabledReason: () => runDisabledReasonOf(designState.get()) ?? '',
      // P333：点击后先弹**进度反馈对话框**（不确定进度 + 已用时间 + 构件数），
      // 完成自动关闭并 toast；成功后自动切到三维 D/C 云图（无 provider/旧宿主
      // 退回提示）。不再自动弹结果对话框。
      run: async () => {
        await runAluminumDesign(api, {
          memberCount: Array.isArray(designState.get()?.members) ? designState.get().members.length : null,
        })
        // 验算结束立刻刷新禁用态（成功事件也会触发一次；在飞去重）。
        void designState.refresh()
      },
    })
    command({
      id: 'aluminum.run-combinations',
      title: () => t('aluminum.ui.check-selected-combinations'),
      group: 'member-aluminum',
      groupLabel: () => t('aluminum.ui.aluminum-alloy'),
      order: 34,
      size: 'small',
      icon: ICON_COMBINATIONS,
      hint: t('aluminum.ui.choose-combinations-for-this-run-multiple-allowed-unselected'),
      enabled: () => runDisabledReasonOf(designState.get()) === null,
      disabledReason: () => runDisabledReasonOf(designState.get()) ?? '',
      run: async () => {
        try {
          const state = await aluminumApi.state()
          const combinations = Array.isArray(state.combinations) ? state.combinations : []
          if (combinations.length === 0) {
            api.notify?.(t('aluminum.ui.no-load-combinations-are-available-define-combinations-in-the'), 'info')
            return
          }
          const selected = await openRunCombinationsDialog(api, { combinations })
          if (selected === undefined) return
          await runAluminumDesign(api, {
            memberCount: Array.isArray(state.members) ? state.members.length : null,
            combinationNames: selected,
          })
          void designState.refresh()
        } catch (error) {
          api.notify?.(
            t('aluminum.ui.could-not-choose-check-combinations-message', { message: error instanceof Error ? error.message : String(error) }),
            'error',
          )
        }
      },
    })
    command({
      id: 'aluminum.results',
      title: () => t('aluminum.ui.results'),
      group: 'member-aluminum',
      groupLabel: () => t('aluminum.ui.aluminum-alloy'),
      order: 35,
      size: 'small',
      icon: ICON_RESULT,
      hint: t('aluminum.ui.governing-items-result-table-d-c-statistics-system-limits-the-dialog'),
      // P333：默认停在「控制项」；打开时不加载构件/结果表数据。
      run: () => showResults(api),
    })
    command({
      id: 'aluminum.cloud',
      title: () => t('aluminum.ui.d-c-cloud-map'),
      group: 'member-aluminum',
      order: 36,
      size: 'small',
      icon: ICON_CLOUD,
      // P331：没有未过期的验算结果时禁用（"请先运行验算" / "结果已过期"）。
      enabled: () => cloudDisabledReasonOf(designState.get()) === null,
      disabledReason: () => cloudDisabledReasonOf(designState.get()) ?? '',
      // P331：优先在三维视口里按 D/C 着色（与位移结果同一套色阶/色条）。
      // P333：结果对话框不再有 D/C 云图页签，因此旧宿主/无 provider 时只给
      // **可操作提示**（不偷偷退回另一个窗口里的第二入口）。
      hint: t('aluminum.ui.colors-members-in-the-3d-view-by-governing-d-c-with-color-bar-older'),
      run: () => {
        if (!switchToCloudView(api, ALUMINUM_UTILIZATION_PROVIDER_ID)) {
          api.notify?.(
            t('aluminum.ui.this-host-does-not-support-the-3d-d-c-cloud-map-missing-api'),
            'warn',
          )
        }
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
