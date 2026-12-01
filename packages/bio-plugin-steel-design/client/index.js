/**
 * 钢结构设计插件的**客户端模块**：独立 Ribbon「钢结构」，结果走对话框。
 *
 * 这是 M0 的「独立 Ribbon 标签」到 M4 的完整界面入口：
 *
 * | 命令 | 行为 |
 * |---|---|
 * | `steel.preferences` | 首选项对话框（规范版本固定、K/L/Cb/β/分类/限值/抗震/高层） |
 * | `steel.groups` | 设计组（组名 + 构件集合 + 组级覆盖） |
 * | `steel.overrides` | 构件覆盖项（三层继承表 + 恢复） |
 * | `steel.run` | **运行验算**（只由用户点击；AI 工具不暴露） |
 * | `steel.results` | 打开结果对话框（结果表页签） |
 * | `steel.cloud` | 打开同一结果对话框的 D/C 云图页签 |
 * | `steel.export` | 导出 CSV / Markdown / HTML |
 *
 * **不注册右栏面板**（P308 用户裁决）：结果只在对话框里看，右栏不出现
 * 「钢结构设计」标签。禁用插件后这些命令、对话框与 Ribbon 标签一起消失
 * （客户端模块不加载），基础结构插件完全不受影响。
 */

import { openExportDialog, openGroupsDialog, openMemberPickerDialog, openPreferencesDialog } from './dialogs.js'
import { openSteelResultsDialog, runSteelDesign } from './panel.js'
import { registerSteelUtilizationProvider } from './result-color.js'
import { ensureStyles } from './ui.js'

export const PLUGIN_ID = 'bio-plugin-steel-design'
export const STEEL_TAB_ID = 'steel'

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
const ICON_LIMITS =
  '<svg viewBox="0 0 24 24" width="24" height="24" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">' +
  '<circle cx="12" cy="12" r="9"/><path d="M12 8v5M12 16h.01"/></svg>'
const ICON_EXPORT =
  '<svg viewBox="0 0 24 24" width="24" height="24" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">' +
  '<path d="M12 3v12M7 10l5 5 5-5"/><path d="M4 19h16"/></svg>'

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

export default {
  id: PLUGIN_ID,
  apply(api) {
    if (api === null || typeof api !== 'object' || typeof api.shell?.registerRibbonTab !== 'function') {
      throw new Error('bio-plugin-steel-design: host facade must provide api.shell.registerRibbonTab(command)')
    }
    ensureStyles(api)
    const disposers = []
    // P326：把「每构件包络最大 D/C」注册成基础视口的**通用结果云图**。
    // 基础结构插件只认 `result-color.js` 的公开契约，不 import 本插件；
    // 禁用本插件后客户端模块不加载，这个 provider 自然消失（基础视口回到
    // 普通构件色）。注册在前：功能区第一次 sync 就能出现「结果云图」按钮。
    disposers.push(registerSteelUtilizationProvider())
    disposers.push(
      api.shell.registerRibbonTab({
        id: STEEL_TAB_ID,
        title: '钢结构',
        // P313：钢结构页签排到**所有页签最后**。平台页签最大 order = 80，
        // CAD 插件自己的页签落在 15–90；取一个远大于它们的槽位，换 profile
        // 时也不会被别的插件页签挤到前面。
        order: 1000,
        empty: {
          title: '暂无钢结构命令',
          hint: '请先装配 bio-plugin-steel-design 并在其首选项里设置设计参数。',
        },
      }),
    )
    const command = (spec) => {
      disposers.push(api.shell.registerRibbonCommand({ tab: STEEL_TAB_ID, ...spec }))
    }
    command({
      id: 'steel.preferences',
      title: '首选项',
      group: 'steel-settings',
      groupLabel: '设计参数',
      // 组序 = 组内最小 order（bio-ui `orderedGroups`）。三组显式分段：
      // 设计参数 10s → 设计 40s → 结果 50s，不靠 group id 的字母序。
      order: 10,
      size: 'large',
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
      group: 'steel-settings',
      order: 11,
      size: 'large',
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
      group: 'steel-settings',
      order: 12,
      size: 'large',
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
      group: 'steel-design',
      groupLabel: '设计',
      order: 40,
      size: 'large',
      icon: ICON_RUN,
      hint: '用户点击触发；读最近一次成功求解结果，不做求解',
      run: async () => {
        await runSteelDesign(api)
        // 失败也打开对话框：错误原因写在对话框里，比只看一条 toast 更容易排查。
        showResults(api, 'governing')
      },
    })
    command({
      id: 'steel.results',
      title: '结果表',
      group: 'steel-results',
      groupLabel: '结果',
      order: 50,
      size: 'large',
      icon: ICON_RESULT,
      hint: '构件/站/组合/N/Mx/My/D-C/控制判据/条文',
      run: () => showResults(api, 'table'),
    })
    command({
      id: 'steel.cloud',
      title: 'D/C 云图',
      group: 'steel-results',
      order: 51,
      size: 'large',
      icon: ICON_CLOUD,
      hint: '按构件控制 D/C 着色的立面/平面投影（宽对话框）',
      run: () => showResults(api, 'cloud'),
    })
    command({
      id: 'steel.export',
      title: '导出报告',
      group: 'steel-results',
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
      id: 'steel.limits',
      title: '范围与限制',
      group: 'steel-results',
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
