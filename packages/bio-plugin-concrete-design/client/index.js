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
 * | `concrete.cloud` | 打开同一结果对话框的 D/C 云图页签 |
 * | `concrete.export` | 导出 CSV / Markdown / HTML |
 * | `concrete.limits` | 范围与限制 |
 *
 * **不注册右栏面板**：结果只在对话框里看，右栏不出现「混凝土设计」标签。
 * 禁用插件后这些命令、对话框与 Ribbon 标签一起消失（客户端模块不加载），
 * 基础结构插件完全不受影响。
 *
 * ## P326 resultColorProvider（预留）
 *
 * 任务要求「结果可注册 P326 的 resultColorProvider（如果该 API 已合并；
 * 没有就预留）」。本模块导出 {@link CONCRETE_RESULT_COLOR_PROVIDER} 并在
 * `apply` 时探测宿主是否提供 `resultColorProviders.register`；没有就静默跳过，
 * 等 P326 合并后无需改本插件的数据结构，只需宿主接上注册表。
 */

import { openExportDialog, openGroupsDialog, openMemberPickerDialog, openPreferencesDialog } from './dialogs.js'
import { openConcreteResultsDialog, runConcreteDesign } from './panel.js'
import { ensureStyles } from './ui.js'

export const PLUGIN_ID = 'bio-plugin-concrete-design'
export const CONCRETE_TAB_ID = 'concrete'

/** P326 结果着色提供者（预留形状；宿主没有注册表时本对象不被使用）。 */
export const CONCRETE_RESULT_COLOR_PROVIDER = Object.freeze({
  id: 'concrete.dc',
  label: '混凝土 D/C',
  /** 结果对话框里云图的着色口径：按构件控制 D/C。 */
  valueKind: 'member-governing-dc',
  /** 阈值与 UI 的 D/C 语义色一致。 */
  thresholds: Object.freeze([
    { max: 0.8, color: 'var(--bio-ok)' },
    { max: 1.0, color: 'var(--bio-warn)' },
    { max: Number.POSITIVE_INFINITY, color: 'var(--bio-error)' },
  ]),
})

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

/** 预留 P326 注册：宿主有 `resultColorProviders.register` 才注册，否则静默跳过。 */
function reserveResultColorProvider(api, disposers) {
  const registry = api?.resultColorProviders ?? api?.shell?.resultColorProviders
  if (registry !== null && typeof registry === 'object' && typeof registry.register === 'function') {
    disposers.push(registry.register(CONCRETE_RESULT_COLOR_PROVIDER))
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
    reserveResultColorProvider(api, disposers)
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
      run: async () => {
        await runConcreteDesign(api)
        // 失败也打开对话框：错误原因写在对话框里，比只看一条 toast 更容易排查。
        showResults(api, 'governing')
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
      hint: '按构件控制 D/C 着色的立面/平面投影（宽对话框）',
      run: () => showResults(api, 'cloud'),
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
