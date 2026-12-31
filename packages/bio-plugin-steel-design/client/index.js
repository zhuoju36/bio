/**
 * 钢结构设计插件的**客户端模块**：共享 Ribbon「构件设计」页签的钢结构分组，结果走对话框。
 *
 * 这是 M0 的「构件设计页签分组」到 M4 的完整界面入口：
 *
 * | 命令 | 行为 |
 * |---|---|
 * | `steel.preferences` | 首选项对话框（规范版本固定、K/L/Cb/β/分类/限值/抗震/高层） |
 * | `steel.groups` | 设计组（组名 + 构件集合 + 组级覆盖） |
 * | `steel.overrides` | 构件覆盖项（三层继承表 + 恢复） |
 * | `steel.run` | **运行验算**（只由用户点击；进度对话框 + 完成后自动 D/C 云图） |
 * | `steel.run-combinations` | **选择组合验算**（只由用户点击；先选组合，再按所选组合运行） |
 * | `steel.results` | 打开结果对话框（默认控制项；点「查询」才取数） |
 * | `steel.cloud` | 三维视口 D/C 云图（P331；无 provider/旧宿主给回退提示） |
 * | `steel.export` | 导出 CSV / Markdown / HTML |
 *
 * **不注册右栏面板**（P308 用户裁决）：结果只在对话框里看，右栏不出现
 * 「钢结构设计」标签。禁用插件后这些命令、对话框与「构件设计」页签里的钢结构
 * 分组一起消失（客户端模块不加载），基础结构插件完全不受影响。
 */

import { steelApi } from './api.js'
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
import { openSteelResultsDialog, runSteelDesign } from './panel.js'
import { STEEL_UTILIZATION_PROVIDER_ID, registerSteelUtilizationProvider } from './result-color.js'
import { ensureStyles } from './ui.js'

export const PLUGIN_ID = 'bio-plugin-steel-design'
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

/**
 * 打开结果对话框。失败不抛给功能区：错误原因写进对话框/通知。
 *
 * @param {object} api
 * @param {'governing'|'table'|'cloud'|'system'} tab
 */
function showResults(api, tab) {
  try {
    openSteelResultsDialog(api, { tab })
  } catch (error) {
    api.notify?.(`打开钢结构结果失败：${error instanceof Error ? error.message : String(error)}`, 'error')
  }
}

/** 当前视口选中的构件 id（去重、正整数；无选择返回空数组）。 */
function selectedMemberIdsOf(api) {
  const selection = api?.structSelection
  if (selection === null || typeof selection !== 'object' || typeof selection.members !== 'function') return []
  try {
    const members = selection.members()
    if (!Array.isArray(members)) return []
    return [...new Set(members.filter((id) => Number.isInteger(id) && id >= 1))]
  } catch {
    return []
  }
}

export default {
  id: PLUGIN_ID,
  apply(api) {
    if (api === null || typeof api !== 'object' || typeof api.shell?.registerRibbonCommand !== 'function') {
      throw new Error('bio-plugin-steel-design: host facade must provide api.shell.registerRibbonCommand(command)')
    }
    ensureStyles(api)
    const disposers = []
    // P326：把「每构件包络最大 D/C」注册成基础视口的**通用结果云图**。
    // 基础结构插件只认 `result-color.js` 的公开契约，不 import 本插件；
    // 禁用本插件后客户端模块不加载，这个 provider 自然消失（基础视口回到
    // 普通构件色）。注册在前：功能区第一次 sync 就能出现「结果云图」按钮。
    disposers.push(registerSteelUtilizationProvider())
    const command = (spec) => {
      disposers.push(api.shell.registerRibbonCommand({ tab: MEMBER_DESIGN_TAB_ID, ...spec }))
    }

    /**
     * 命令可用性缓存（P331）：「运行验算」要求有未过期的结构求解结果，
     * 「D/C 云图」要求有未过期的验算结果。
     *
     * 状态来自服务端权威的 `GET /api/steel/state`（`analysisReady` /
     * `result` / `resultStale`）。求解完成、文档替换、验算结束、设计参数
     * 变化都会重拉，并 `ribbon.refresh()` 让禁用态实时更新——不能等下一次
     * 别的事件顺带刷新。
     */
    const designState = createDesignStateCache({
      load: () => steelApi.state(),
      targetWindow: typeof window === 'undefined' ? null : window,
      events: [
        'bio:steel-changed',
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
      id: 'steel.preferences',
      title: '首选项',
      group: 'member-steel',
      groupLabel: '钢结构',
      // 同材料 8 个命令共享一个分组；order 同时决定组内顺序和「构件设计」页签内
      // 四个材料分组的排列（钢结构 10s → 混凝土 20s → 铝合金 30s → 木结构 40s）。
      order: 10,
      size: 'small',
      icon: ICON_PREFERENCES,
      hint: '规范版本、结构体系、抗震、默认 K/L/Cb/β、截面分类、D/C 限值',
      run: () => {
        openPreferencesDialog(api).catch((error) =>
          api.notify?.(`打开首选项失败：${error instanceof Error ? error.message : String(error)}`, 'error'),
        )
      },
    })
    command({
      id: 'steel.groups',
      title: '设计组',
      group: 'member-steel',
      order: 11,
      size: 'small',
      icon: ICON_GROUP,
      hint: '组名 + 构件集合 + 组级覆盖项（一个构件只属于一个组）',
      run: () => {
        openGroupsDialog(api).catch((error) =>
          api.notify?.(`打开设计组失败：${error instanceof Error ? error.message : String(error)}`, 'error'),
        )
      },
    })
    command({
      id: 'steel.overrides',
      title: '构件覆盖项',
      group: 'member-steel',
      order: 12,
      size: 'small',
      icon: ICON_OVERRIDE,
      hint: 'K/L、Cb/Cm、β、截面分类、设计截面、抗震等级、D/C 限值（优先级最高）',
      run: () => {
        openMemberPickerDialog(api).catch((error) =>
          api.notify?.(`打开覆盖项失败：${error instanceof Error ? error.message : String(error)}`, 'error'),
        )
      },
    })
    command({
      id: 'steel.run',
      title: '运行验算',
      group: 'member-steel',
      groupLabel: '钢结构',
      order: 13,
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
        // B-13：默认运行优先只算当前选中的构件；没有选区才走全模型（届时服务端
        // 若判定规模超限会返回 413 并给出收窄方式，用户可显式确认全量）。
        const selected = selectedMemberIdsOf(api)
        const total = Array.isArray(designState.get()?.members) ? designState.get().members.length : null
        await runSteelDesign(api, {
          memberCount: selected.length > 0 ? selected.length : total,
          ...(selected.length > 0 ? { memberIds: selected } : {}),
        })
        // 验算结束立刻刷新禁用态（成功事件也会触发一次；在飞去重）。
        void designState.refresh()
      },
    })
    command({
      id: 'steel.run-combinations',
      title: '选择组合验算…',
      group: 'member-steel',
      groupLabel: '钢结构',
      order: 14,
      size: 'small',
      icon: ICON_COMBINATIONS,
      hint: '选择本次要验算的组合（可多选）；未选组合不参与结果与 D/C 汇总',
      enabled: () => runDisabledReasonOf(designState.get()) === null,
      disabledReason: () => runDisabledReasonOf(designState.get()) ?? '',
      run: async () => {
        try {
          const state = await steelApi.state()
          const combinations = Array.isArray(state.combinations) ? state.combinations : []
          if (combinations.length === 0) {
            api.notify?.('当前没有可用的荷载组合：请先在文档中定义组合，并确保组合引用的工况都已完成求解。', 'info')
            return
          }
          const selected = await openRunCombinationsDialog(api, { combinations })
          if (selected === undefined) return
          const selectedMembers = selectedMemberIdsOf(api)
          const total = Array.isArray(state.members) ? state.members.length : null
          await runSteelDesign(api, {
            memberCount: selectedMembers.length > 0 ? selectedMembers.length : total,
            ...(selectedMembers.length > 0 ? { memberIds: selectedMembers } : {}),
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
      id: 'steel.results',
      title: '结果',
      group: 'member-steel',
      groupLabel: '钢结构',
      order: 15,
      size: 'small',
      icon: ICON_RESULT,
      hint: '控制项/结果表/D-C 统计/体系限制；打开不取数，点「查询」后才加载',
      // P333：默认停在「控制项」；打开时不加载构件/结果表数据。
      run: () => showResults(api),
    })
    command({
      id: 'steel.cloud',
      title: 'D/C 云图',
      group: 'member-steel',
      order: 16,
      size: 'small',
      icon: ICON_CLOUD,
      // P331：没有未过期的验算结果时禁用（"请先运行验算" / "结果已过期"）。
      enabled: () => cloudDisabledReasonOf(designState.get()) === null,
      disabledReason: () => cloudDisabledReasonOf(designState.get()) ?? '',
      // P331：优先在三维视口里按 D/C 着色（与位移结果同一套色阶/色条）。
      // P333：结果对话框不再有 D/C 云图页签，因此旧宿主/无 provider 时只给
      // **可操作提示**（不偷偷退回另一个窗口里的第二入口）。
      hint: '在三维视图中按构件控制 D/C 着色（带色条）；旧宿主提示不支持',
      run: () => {
        if (!switchToCloudView(api, STEEL_UTILIZATION_PROVIDER_ID)) {
          api.notify?.(
            '当前宿主不支持三维 D/C 云图（缺 api.structResultView）；请在结果对话框「D/C 统计」查看分布。',
            'warn',
          )
        }
      },
    })
    command({
      id: 'steel.export',
      title: '导出报告',
      group: 'member-steel',
      order: 17,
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
